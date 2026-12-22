// `specfit import <Confluence page address>`: reads one page of a Confluence Cloud site and
// hands it to the importer (src/importer.ts) as HTML. Read-only, one or two GETs of the v2 API:
//
// - `export_view`: the page as Confluence renders it for an export. Code, tables and
//   draw.io previews come as plain HTML, with none of the page's scripts.
// - `atlas_doc_format`: only for macros of Forge apps (HTML Macro Pro and the like), which the
//   export replaces with a sentence. The HTML an author wrote in one is put back in its place.
//
// A public page is read directly. Any other is read in the person's own Chrome, where they are
// logged in to Confluence: a short `claude --chrome` opens the API address in a tab, reads it and
// closes the tab, in one call; a long page is read so in parts, each by its own `claude`.
// Specfit keeps no login and asks for none. What the page says is taken
// from that call's result as it came, never from what the model writes; and the process is ended
// as the result arrives, so nothing written in a page can steer it.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImportError, type ImportInput } from './importer.ts';
import { specfitSource, type SpecfitSource } from './source-macro.ts';

export interface PageRef {
  /** `https://<site>.atlassian.net` */
  site: string;
  kind: 'pages' | 'blogposts';
  id: string;
}

export const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** The page id in a short link (`/wiki/x/<code>`): its little-endian bytes in base64, `-` for `/`, `_` for `+`, the zeros at the end cut. */
function shortLinkId(code: string): string | null {
  if (!/^[\w-]{1,11}$/.test(code)) return null;
  const bytes = Buffer.from(code.replace(/-/g, '/').replace(/_/g, '+').padEnd(11, 'A'), 'base64');
  const id = bytes.readBigUInt64LE(0);
  return id > 0n ? String(id) : null;
}

/** The page an address names. Throws ImportError for anything but a page or blog post of a Confluence Cloud site. */
export function parsePageUrl(address: string): PageRef {
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    throw new ImportError(`${address} is not an address`, 'unsupported');
  }
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.atlassian.net') || u.port) {
    throw new ImportError('only pages of a Confluence Cloud site (https://<site>.atlassian.net/wiki/…) can be imported by address; for anything else, save it as .html or .md and import the file', 'unsupported');
  }
  const path = u.pathname;
  const ref = (kind: PageRef['kind'], id: string): PageRef => ({ site: u.origin, kind, id });
  const blog = /^\/wiki\/spaces\/[^/]+\/blog\/(?:\d{4}\/\d{2}\/\d{2}\/|edit-v2\/)?(\d+)(?:\/|$)/.exec(path);
  if (blog) return ref('blogposts', blog[1]!);
  const page = /^\/wiki\/spaces\/[^/]+\/pages\/(?:edit-v2\/|edit\/)?(\d+)(?:\/|$)/.exec(path);
  if (page) return ref('pages', page[1]!);
  const query = u.searchParams.get('pageId');
  if (/^\/wiki\/pages\/\w+\.action$/.test(path) && query && /^\d+$/.test(query)) return ref('pages', query);
  const short = /^\/wiki\/x\/([^/]+)\/?$/.exec(path);
  const id = short && shortLinkId(short[1]!);
  if (id) return ref('pages', id);
  throw new ImportError('that address is not a Confluence page: open the page and copy the address of the page itself (…/wiki/spaces/<space>/pages/<number>/…)', 'unsupported');
}

// ---------- the page ----------

type Format = 'export_view' | 'atlas_doc_format';
interface Body {
  title: string;
  body: string;
  /** Confluence's `version.number`; null when the answer has none. */
  version: number | null;
}
/** Reads one form of the page; null when the site does not show it (Confluence answers 404 for a page one may not see). */
/** `format` null asks for the page without its body (its title and version only). */
type Reader = (ref: PageRef, format: Format | null) => Promise<Body | null>;

const apiUrl = (ref: PageRef, format: Format | null) => `${ref.site}/wiki/api/v2/${ref.kind}/${ref.id}${format ? `?body-format=${format}` : ''}`;
const hostOf = (ref: PageRef) => new URL(ref.site).hostname;

/** The API's answer, or null for its "not found". Throws when it is neither. */
function bodyOf(answer: unknown, ref: PageRef, format: Format | null): Body | null {
  const j = answer as { id?: string; title?: string; version?: { number?: unknown }; errors?: { status?: number }[]; body?: Record<string, { value?: string }> } | null;
  if ([401, 403, 404].includes(j?.errors?.[0]?.status ?? 0)) return null;
  const body = format ? j?.body?.[format]?.value : '';
  if (typeof body !== 'string' || String(j?.id) !== ref.id) throw new ImportError(`${hostOf(ref)} did not answer with the page`, 'notFile');
  const n = j?.version?.number;
  return { title: j?.title?.trim() || `Confluence page ${ref.id}`, body, version: typeof n === 'number' && Number.isInteger(n) ? n : null };
}

/** As anyone: what a public page answers. */
export const readPublic: Reader = async (ref, format) => {
  let r: Response;
  try {
    r = await fetch(apiUrl(ref, format), { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new ImportError(`could not reach ${hostOf(ref)}: ${e instanceof Error ? e.message : String(e)}`, 'notFile');
  }
  if ([301, 302, 303, 307, 308, 401, 403, 404].includes(r.status)) return null;
  if (!r.ok) throw new ImportError(`${hostOf(ref)} answered ${r.status}; try again later`, 'notFile');
  return bodyOf(await r.json().catch(() => null), ref, format);
};

const CHROME = 'mcp__claude-in-chrome__';
const CHROME_TOOLS = ['tabs_context_mcp', 'browser_batch', 'navigate', 'javascript_tool', 'get_page_text', 'tabs_close_mcp'].map(t => CHROME + t);
const CHROME_MS = 120_000;
/** Characters of the API's answer read in one go: Chrome checks a tool result for sensitive data only up to about 60 KB, and cuts the rest. */
export const PART_CHARS = 25_000;
/** The most parts read for one page: about 500 KB. */
const MAX_PARTS = 20;
/** What to do instead, when Chrome cannot read it. */
const BY_HAND = 'Or copy the page\'s text and paste it into an empty design (specfit <name>)';
const PART = /<<<SPECFIT (\d+)>>>([\s\S]*)<<<SPECFIT END>>>/;

/** The text blocks of the tool results in one line of `claude`'s stream. */
function toolTexts(line: string): string[] {
  let o: { type?: string; message?: { content?: unknown } };
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  if (o.type !== 'user' || !Array.isArray(o.message?.content)) return [];
  return (o.message.content as { type?: string; content?: unknown }[])
    .filter(c => c.type === 'tool_result')
    .flatMap(c => (typeof c.content === 'string' ? [c.content] : Array.isArray(c.content) ? (c.content as { text?: unknown }[]).map(t => t.text) : []))
    .filter((t): t is string => typeof t === 'string');
}

/**
 * One part of the API's answer, as `get_page_text` showed it (null when Chrome showed nothing).
 * The tab's text is swapped for characters `from`..`from + PART_CHARS` of it, between markers that
 * also carry its whole length. All of it happens in the one browser_batch the model sends before it
 * has seen anything of the page, and the process is ended as that batch's result arrives.
 */
async function chromePart(ref: PageRef, url: string, from: number): Promise<string> {
  const swap = `const t = (document.querySelector('pre') || document.body).textContent; document.body.style.whiteSpace = 'pre'; document.body.textContent = '<<<SPECFIT ' + t.length + '>>>' + t.slice(${from}, ${from + PART_CHARS}) + '<<<SPECFIT END>>>'; 'ok'`;
  const prompt = [
    'Do exactly this with the Claude in Chrome tools, and nothing else:',
    '1. tabs_context_mcp with createIfEmpty true. Use the tab it lists.',
    `2. One browser_batch call on that tab with exactly four actions: navigate to ${url} ; javascript_tool with action javascript_exec and this text: ${swap} ; get_page_text with max_chars 4000000 ; tabs_close_mcp.`,
    '3. Answer only: done.',
  ].join('\n');
  // In an empty folder of its own (no project, nothing another user put in the shared temp dir), with no settings,
  // hooks or other MCP servers; the only built-in tool loads the Chrome ones.
  const cwd = mkdtempSync(join(tmpdir(), 'specfit-chrome-'));
  const child = spawn(
    'claude',
    ['-p', '--chrome', '--model', 'haiku', '--tools', 'ToolSearch', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--output-format', 'stream-json', '--verbose', '--allowedTools', ['ToolSearch', ...CHROME_TOOLS].join(',')],
    { cwd, env: { ...process.env, MAX_MCP_OUTPUT_TOKENS: '1000000', CMUX_CLAUDE_HOOKS_DISABLED: '1' }, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const timer = setTimeout(() => child.kill('SIGKILL'), CHROME_MS);
  const stop = () => child.kill('SIGKILL');
  process.once('exit', stop);
  let said = '';
  let page: string | null = null;
  try {
    const failed = new Promise<never>((_, no) =>
      child.once('error', e =>
        no(new ImportError((e as NodeJS.ErrnoException).code === 'ENOENT' ? `${hostOf(ref)} shows that page only after a login. Specfit reads it in your Chrome through Claude Code, and there is no \`claude\` command here. ${BY_HAND}` : `could not start claude: ${e.message}`, 'notFile')),
      ),
    );
    child.stdin.on('error', () => {}); // it may be gone already; `failed` or the empty result says why
    child.stdin.end(prompt);
    child.stderr.on('data', d => (said = `${said}${d}`.slice(-2000)));
    const read = async () => {
      let rest = '';
      child.stdout.setEncoding('utf8');
      for await (const chunk of child.stdout) {
        const lines = `${rest}${chunk}`.split('\n');
        rest = lines.pop()!;
        for (const line of lines) {
          const texts = toolTexts(line);
          const hit = texts.find(t => /^(?:\[get_page_text\] )?Title: /.test(t) && t.includes('\n---\n'));
          if (hit) return hit;
          const no = texts.find(t => /permission|not connected|no .{0,200}extension|error/i.test(t));
          if (no) said = no;
          const end = /"type":"result".*?"result":("(?:[^"\\]|\\.)*")/.exec(line);
          if (end && !said) said = JSON.parse(end[1]!) as string;
        }
      }
      return null;
    };
    page = await Promise.race([read(), failed]);
  } finally {
    clearTimeout(timer);
    process.removeListener('exit', stop);
    stop();
    rmSync(cwd, { recursive: true, force: true });
  }
  if (page === null) {
    const why = said.trim().split('\n')[0]?.slice(0, 200);
    throw new ImportError(`could not read the page in Chrome${why ? ` (${why})` : ''}. Chrome must be open with the Claude extension connected to Claude Code (run \`claude --chrome\` once to check) and allowed on ${hostOf(ref)}. ${BY_HAND}`, 'notFile');
  }
  return page.slice(page.indexOf('\n---\n') + 5);
}

/** In the person's Chrome, as whoever is logged in there: part by part, each in its own short `claude`. */
export const readInChrome: Reader = async (ref, format) => {
  const url = apiUrl(ref, format);
  const tooLong = (kb: string) => new ImportError(`the page is too long to read through Chrome (${kb}); nothing was imported. ${BY_HAND}, or import its parts one by one`, 'tooLarge');
  let json = '';
  let total = -1;
  for (let k = 0; total < 0 || k * PART_CHARS < total; k++) {
    const shown = await chromePart(ref, url, k * PART_CHARS);
    if (/\[cut off here:[^\]]*\]\s*$/.test(shown)) throw tooLong(`over ${Math.round(PART_CHARS / 1000)} KB in one part`);
    const part = PART.exec(shown);
    if (!part) {
      json = shown; // Chrome showed something else, such as a login page: what it is is said below
      break;
    }
    const length = Number(part[1]);
    if (total >= 0 && length !== total) throw new ImportError(`the page changed while it was read; try again`, 'notFile');
    total = length;
    if (k === 0 && total > MAX_PARTS * PART_CHARS) throw tooLong(`over ${Math.round((MAX_PARTS * PART_CHARS) / 1000)} KB`);
    json += part[2];
  }
  let answer: unknown;
  try {
    answer = JSON.parse(json);
  } catch {
    throw new ImportError(`${hostOf(ref)} did not show the page in Chrome: check that you are logged in there. ${BY_HAND}`, 'notFile');
  }
  return bodyOf(answer, ref, format);
};

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** What `export_view` writes where an app's macro has no export. */
const NO_EXPORT = /<div>We don(?:'|’|&#39;|&rsquo;)t have a way to export this macro\.<\/div>/g;

interface AdfNode {
  type?: string;
  attrs?: { extensionType?: string; extensionTitle?: string; text?: string; parameters?: { extensionTitle?: string; guestParams?: { body?: unknown } } };
  content?: AdfNode[];
}

/** The HTML an author wrote in an app's macro: as it is, or in base64 (HTML Macro Pro). Null when the macro holds no HTML. */
function macroHtml(body: unknown): string | null {
  if (typeof body !== 'string') return null;
  const html = isBase64(body) ? Buffer.from(body, 'base64').toString('utf8') : body;
  // A tag: `<` and a letter or `!`, with a `>` after it.
  return /<[a-z!]/i.test(html.slice(0, Math.max(0, html.lastIndexOf('>')))) ? html : null;
}

/** The app macros of a page, in the order they stand in. */
function appMacros(adf: string): { title: string; html: string | null }[] {
  const out: { title: string; html: string | null }[] = [];
  const walk = (n: AdfNode) => {
    if (/extension$/i.test(n.type ?? '') && n.attrs?.extensionType === 'com.atlassian.ecosystem') {
      out.push({ title: n.attrs.parameters?.extensionTitle ?? n.attrs.text ?? 'app', html: macroHtml(n.attrs.parameters?.guestParams?.body) });
    }
    for (const c of n.content ?? []) walk(c);
  };
  try {
    walk(JSON.parse(adf) as AdfNode);
  } catch {
    return [];
  }
  return out;
}

export interface Page {
  title: string;
  input: ImportInput;
  /** Pictures left out: the text keeps their names and links. */
  images: number;
  /** Titles of app macros whose content could not be read. */
  macros: string[];
  /** Confluence's version of the page; null when the answer had none. */
  version: number | null;
  /** The Specfit design this page is an export of; null for any other page. */
  design: SpecfitSource | null;
}

/** As /^[A-Za-z0-9+/\s]+=*\s*$/ tests it: base64 text, perhaps padded with `=`, in one pass. */
export function isBase64(body: string): boolean {
  let e = body.length;
  while (e > 0 && /\s/.test(body[e - 1]!)) e--;
  // Blanks alone are base64 text too: the pattern's class holds \s.
  if (e === 0) return body.length > 0;
  while (e > 0 && body[e - 1] === '=') e--;
  return e > 0 && /^[A-Za-z0-9+/\s]+$/.test(body.slice(0, e));
}

const TAG_START = /<(?:a|img)\b/gi;

/**
 * `html` with `f` of each `<a …>` and `<img …>`, the tags /<(?:a|img)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi
 * finds, in one pass: where a tag ends after a quote is the same from wherever the quote was reached, so
 * it is worked out once for each quote.
 */
export function mapTags(html: string, f: (tag: string) => string): string {
  /** For a quote that opens a value: the end of the tag it is in, or -1 when that never closes. */
  const after = new Map<number, number>();
  const endFrom = (from: number): number => {
    const quotes: number[] = [];
    let end = -1;
    for (let i = from; i < html.length; ) {
      const c = html[i]!;
      if (c === '>') end = i + 1;
      if (c === '>' || c === '<') break;
      if (c !== '"' && c !== "'") {
        i++;
        continue;
      }
      const known = after.get(i);
      if (known !== undefined) {
        end = known;
        break;
      }
      quotes.push(i);
      const close = html.indexOf(c, i + 1);
      if (close < 0) break;
      i = close + 1;
    }
    for (const q of quotes) after.set(q, end);
    return end;
  };
  let out = '';
  let last = 0;
  for (const m of html.matchAll(TAG_START)) {
    if (m.index < last) continue;
    const end = endFrom(m.index + m[0].length);
    if (end < 0) continue;
    out += html.slice(last, m.index) + f(html.slice(m.index, end));
    last = end;
  }
  return out + html.slice(last);
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)?.[1] ?? '';

/** The two bodies as one HTML document the importer takes: the title as a heading, macros in place, pictures named, links absolute. */
export function pageHtml(ref: PageRef, title: string, exported: string, adf: string | null): Page {
  const holes = exported.match(NO_EXPORT)?.length ?? 0;
  const found = adf === null ? [] : appMacros(adf);
  const design = found.reduce<SpecfitSource | null>((d, m) => d ?? (m.html ? specfitSource(m.html) : null), null) ?? specfitSource(exported);
  // An app may have an export of its own. Then which macro a hole stands for is not known: what was found goes at the end.
  const placed = found.length === holes;
  const missing: string[] = [];
  const note = (name: string) => {
    missing.push(name);
    return `<p><em>Not imported from Confluence: ${escapeHtml(name)}</em></p>`;
  };
  let i = 0;
  let html = exported.replace(NO_EXPORT, () => {
    const m = placed ? found[i++] : undefined;
    return m?.html ?? note(m?.title ?? 'a macro');
  });
  if (!placed) html += found.map(m => m.html ?? '').join('\n');

  let images = 0;
  html = mapTags(html, tag => {
    const abs = tag.replace(/(\s(?:href|src)=")\/(?!\/)/gi, `$1${ref.site}/`);
    if (!/^<img/i.test(tag)) return abs;
    const cls = attr(tag, 'class');
    if (/expand-control|aui-icon/.test(cls)) return '';
    if (/emoticon/.test(cls)) return attr(tag, 'data-emoji-fallback') || attr(tag, 'alt');
    images++;
    const src = attr(abs, 'src').replace(/&amp;/g, '&');
    let file = src.split(/[?#]/)[0]!.split('/').pop() ?? '';
    try {
      file = decodeURIComponent(file);
    } catch {
      // not encoded as a URL should be: shown as it is
    }
    const name = attr(tag, 'alt') || escapeHtml(src.startsWith('data:') ? 'inline picture' : file || 'picture');
    return `<img alt="Not imported: ${name}" src="${escapeHtml(src.startsWith('data:') ? '' : src)}">`;
  });

  const doc = `<!DOCTYPE html>\n<meta charset="utf-8">\n<h1>${escapeHtml(title)}</h1>\n${html}\n`;
  return { title, input: { filename: `confluence-${ref.id}.html`, bytes: new TextEncoder().encode(doc) }, images, macros: missing, version: null, design };
}

/** The page at `address`: as anyone, or else in the person's Chrome. `say` tells them before Chrome opens a tab. */
export async function readPage(address: string, say: (line: string) => void): Promise<Page> {
  const ref = parsePageUrl(address);
  let read = readPublic;
  let main = await read(ref, 'export_view');
  if (!main) {
    say(`${hostOf(ref)} shows that page only after a login: reading it in your Chrome, which takes about 20 seconds (a long page longer)…`);
    read = readInChrome;
    main = await read(ref, 'export_view');
  }
  if (!main) throw new ImportError(`${hostOf(ref)} has no such page, or the account logged in to it in Chrome may not see it (or none is logged in)`, 'notFile');
  let adf: string | null = null;
  if (main.body.search(NO_EXPORT) >= 0) {
    if (read === readInChrome) say('Part of the page is in an app\'s macro: reading that too…');
    adf = (await read(ref, 'atlas_doc_format'))?.body ?? null;
  }
  return { ...pageHtml(ref, main.title, main.body, adf), version: main.version };
}

/** The page's current Confluence version, asked without its body: as anyone, or else in the person's Chrome. */
export async function readPageVersion(address: string, say: (line: string) => void): Promise<number> {
  const ref = parsePageUrl(address);
  let page = await readPublic(ref, null);
  if (!page) {
    say(`${hostOf(ref)} shows that page only after a login: reading it in your Chrome…`);
    page = await readInChrome(ref, null);
  }
  if (!page) throw new ImportError(`${hostOf(ref)} has no such page, or the account logged in to it in Chrome may not see it (or none is logged in)`, 'notFile');
  if (page.version === null) throw new ImportError(`${hostOf(ref)} did not say which version the page is at`, 'notFile');
  return page.version;
}
