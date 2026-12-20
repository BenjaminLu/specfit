// The document's Markdown as it reads: what Prose shows for a heading, a paragraph and the
// code between them. It covers what specs use: bold, italics, code, links, lists, tables, quotes and
// line breaks. Everything is escaped; anything else stays as it was written. A picture is
// shown as a link: the page loads nothing from outside.

import { FENCE_RE } from '../src/parse/doc.ts';
import { esc } from './util.ts';

// The inline marks are found in one pass. As a pattern, a mark with no end (a `**`, a `[`, a backtick)
// was read from each place it appears to the end of the text, which takes time in the square of the
// text's length on text written by someone else. The scan below finds the same marks as
//   \\(PUNCT) | (`+)(?!`)(.+?)(?<!`)\2(?!`) | !\[LABEL\]URL | \[LABEL\]URL
//   | \*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*) | (?<![\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*]) | (<br\s*/?>| {2,}\n)
// (flags gs), where LABEL is ((?:\\.|`[^`]*`|[^\]\\`])*) and URL what addressAt below reads: at each place
// the first mark that can start there, from left to right. Each end is looked up in a list of where
// the ends are, never searched for again from each start.

type Mark =
  | { kind: 'char'; ch: string }
  | { kind: 'code'; code: string }
  | { kind: 'picture'; alt: string; href: string }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'bold'; text: string }
  | { kind: 'em'; text: string }
  | { kind: 'br' };

const PUNCT = /[!-/:-@[-`{-~]/;
const BR = /<br\s*\/?>/y;
const SPACE = /\s/;
const WORD = /\w/;

/** The places that pass `test`, in order, and the first one at or after a place, for places asked in order. */
function ends(n: number, test: (i: number) => boolean) {
  const at: number[] = [];
  for (let i = 0; i < n; i++) if (test(i)) at.push(i);
  let k = 0;
  return (from: number) => {
    while (k < at.length && at[k]! < from) k++;
    return at[k];
  };
}

/**
 * A link's address from its `(` at `i`, and where it ends, the same as
 * /\(\s*<?((?:[^\s()<>]|\([^\s()]*\))*)>?(?:\s+"[^"]*")?\s*\)/y, where the two runs of blanks tried every way
 * to share one run between them.
 */
export function addressAt(text: string, i: number): { href: string; end: number } | null {
  if (text[i] !== '(') return null;
  const blanks = (k: number) => {
    while (k < text.length && SPACE.test(text[k]!)) k++;
    return k;
  };
  /** From the end of the address: a title, if there is one, and the `)`. */
  const close = (k: number) => {
    let e = blanks(k);
    if (e > k && text[e] === '"') {
      const q = text.indexOf('"', e + 1);
      if (q < 0) return -1;
      e = blanks(q + 1);
    }
    return text[e] === ')' ? e + 1 : -1;
  };
  const start = blanks(i + 1);
  const from = text[start] === '<' ? start + 1 : start;
  let k = from;
  for (; k < text.length; k++) {
    const ch = text[k]!;
    if (ch === '(') {
      let q = k + 1;
      while (q < text.length && text[q] !== '(' && text[q] !== ')' && !SPACE.test(text[q]!)) q++;
      if (text[q] !== ')') break;
      k = q;
    } else if (ch === ')' || ch === '<' || ch === '>' || SPACE.test(ch)) break;
  }
  const end = close(text[k] === '>' ? k + 1 : k);
  if (end >= 0) return { href: text.slice(from, k), end };
  // A title alone, with blanks in it: read above as an address.
  const alone = start > i + 1 && text[start] === '"' ? close(i + 1) : -1;
  return alone >= 0 ? { href: '', end: alone } : null;
}

function* marks(text: string): Generator<{ index: number; end: number; mark: Mark }> {
  const n = text.length;
  const c = (i: number) => text[i];
  const space = (i: number) => i < 0 || i >= n || SPACE.test(text[i]!);

  // Code: each run of backticks, by its length.
  const runs = new Map<number, number[]>();
  const runEnd = new Int32Array(n + 1);
  for (let i = n - 1; i >= 0; i--) runEnd[i] = c(i) === '`' ? (c(i + 1) === '`' ? runEnd[i + 1]! : i + 1) : i;
  for (let i = 0; i < n; i++) if (c(i) === '`' && c(i - 1) !== '`') (runs.get(runEnd[i]! - i) ?? runs.set(runEnd[i]! - i, []).get(runEnd[i]! - i)!).push(i);
  const runAt = new Map<number, number>();
  const codeEnd = (len: number, from: number) => {
    const list = runs.get(len);
    if (!list) return undefined;
    let k = runAt.get(len) ?? 0;
    while (k < list.length && list[k]! < from) k++;
    runAt.set(len, k);
    return list[k];
  };

  const boldEnd = ends(n, q => c(q) === '*' && c(q + 1) === '*' && c(q + 2) !== '*' && q > 0 && !space(q - 1));
  const emEnd = ends(n, q => c(q) === '*' && q > 0 && !space(q - 1) && c(q - 1) !== '*' && !(q + 1 < n && (WORD.test(c(q + 1)!) || c(q + 1) === '*')));

  // A label read from a place: where it stops, at a `]` or not. Each place is read once.
  const labelStop = new Int32Array(n + 1).fill(-1);
  const labelEnd = (from: number) => {
    const seen: number[] = [];
    let k = from;
    let stop = -1;
    while (stop < 0) {
      if (labelStop[k]! >= 0) stop = labelStop[k]!;
      else {
        seen.push(k);
        const ch = c(k);
        if (ch === undefined || ch === ']') stop = k;
        else if (ch === '\\') k + 1 < n ? (k += 2) : (stop = k);
        else if (ch === '`') {
          const j = text.indexOf('`', k + 1);
          j < 0 ? (stop = k) : (k = j + 1);
        } else k++;
      }
    }
    for (const v of seen) labelStop[v] = stop;
    return stop;
  };
  const urls = new Map<number, ReturnType<typeof addressAt>>();
  const urlAt = (i: number) => {
    if (!urls.has(i)) urls.set(i, addressAt(text, i));
    return urls.get(i)!;
  };
  const linkAt = (from: number) => {
    const e = labelEnd(from);
    if (c(e) !== ']') return null;
    const u = urlAt(e + 1);
    return u ? { label: text.slice(from, e), href: u.href, end: u.end } : null;
  };

  for (let i = 0; i < n; ) {
    const ch = c(i);
    let hit: { end: number; mark: Mark } | null = null;
    if (ch === '\\') {
      if (i + 1 < n && PUNCT.test(c(i + 1)!)) hit = { end: i + 2, mark: { kind: 'char', ch: c(i + 1)! } };
    } else if (ch === '`') {
      const len = runEnd[i]! - i;
      const q = codeEnd(len, i + len + 1);
      if (q !== undefined) hit = { end: q + len, mark: { kind: 'code', code: text.slice(i + len, q) } };
    } else if (ch === '!') {
      const l = c(i + 1) === '[' ? linkAt(i + 2) : null;
      if (l) hit = { end: l.end, mark: { kind: 'picture', alt: l.label, href: l.href } };
    } else if (ch === '[') {
      const l = linkAt(i + 1);
      if (l) hit = { end: l.end, mark: { kind: 'link', label: l.label, href: l.href } };
    } else if (ch === '*') {
      if (c(i + 1) === '*' && i + 2 < n && !space(i + 2)) {
        const q = boldEnd(i + 3);
        if (q !== undefined) hit = { end: q + 2, mark: { kind: 'bold', text: text.slice(i + 2, q) } };
      }
      if (!hit && !(i > 0 && (WORD.test(c(i - 1)!) || c(i - 1) === '*')) && i + 1 < n && !space(i + 1) && c(i + 1) !== '*') {
        const q = emEnd(i + 2);
        if (q !== undefined) hit = { end: q + 1, mark: { kind: 'em', text: text.slice(i + 1, q) } };
      }
    } else if (ch === '<') {
      BR.lastIndex = i;
      const m = BR.exec(text);
      if (m) hit = { end: i + m[0].length, mark: { kind: 'br' } };
    } else if (ch === ' ') {
      // A run of blanks: a break when two or more end the line, and nothing from any blank inside it.
      let j = i;
      while (c(j) === ' ') j++;
      if (j - i >= 2 && c(j) === '\n') hit = { end: j + 1, mark: { kind: 'br' } };
      else {
        i = j;
        continue;
      }
    }
    if (hit) {
      yield { index: i, ...hit };
      i = hit.end;
    } else i++;
  }
}

/** Code's text without the one blank that pads each side, when it has more than blanks. */
const unpad = (t: string) => (t.length >= 3 && t[0] === ' ' && t[t.length - 1] === ' ' && /\S/.test(t) ? t.slice(1, -1) : t);

const link = (href: string, html: string) =>
  /^(https?:\/\/|mailto:)/i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html;

/** Marks inside marks past this many are shown as written: each level reads its text again, one call deeper. */
const MAX_MARKS = 10;

/** One run of text. */
export const inlineHTML = (text: string): string => inlineAt(text, 0);

function inlineAt(text: string, depth: number): string {
  if (depth > MAX_MARKS) return esc(text);
  let out = '';
  let last = 0;
  for (const { index, end, mark: m } of marks(text)) {
    out += esc(text.slice(last, index));
    last = end;
    if (m.kind === 'char') out += esc(m.ch);
    else if (m.kind === 'code') out += `<code>${esc(unpad(m.code))}</code>`;
    else if (m.kind === 'picture') out += link(m.href, inlineAt(m.alt, depth + 1) || esc(m.href));
    else if (m.kind === 'link') out += link(m.href, inlineAt(m.label, depth + 1));
    else if (m.kind === 'bold') out += `<b>${inlineAt(m.text, depth + 1)}</b>`;
    else if (m.kind === 'em') out += `<em>${inlineAt(m.text, depth + 1)}</em>`;
    else out += '<br>';
  }
  return out + esc(text.slice(last));
}

const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);
const isLineEnd = (c: string | undefined) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';

/**
 * The text without list and quote marks at its line starts, the same as
 * .replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/gm, ''), in one pass: the blanks after a line start are read
 * once, where the pattern would read a run of blank lines again from each of them.
 */
function dropListMarks(text: string): string {
  let out = '';
  let last = 0;
  const nextLine = (from: number) => {
    for (let i = from; i < text.length; i++) if (isLineEnd(text[i])) return i + 1;
    return -1;
  };
  for (let s = 0; s >= 0 && s <= text.length; ) {
    let k = s;
    while (isSpace(text[k])) k++;
    let m = -1;
    if ('-*+>'.includes(text[k] ?? 'x')) m = k + 1;
    else {
      let d = k;
      while (text[d]! >= '0' && text[d]! <= '9') d++;
      if (d > k && (text[d] === '.' || text[d] === ')')) m = d + 1;
    }
    let j = m;
    while (m >= 0 && isSpace(text[j])) j++;
    if (m >= 0 && j > m) {
      out += text.slice(last, s);
      last = j;
      s = isLineEnd(text[j - 1]) ? j : nextLine(j);
    } else s = nextLine(Math.max(s, k));
  }
  return out + text.slice(last);
}

/** The same text with no marks, for a label. */
export const plainText = (text: string): string => plainAt(text, 0);

function plainAt(text: string, depth: number): string {
  if (depth > MAX_MARKS) return text;
  const t = dropListMarks(text);
  let out = '';
  let last = 0;
  for (const { index, end, mark: m } of marks(t)) {
    out += t.slice(last, index);
    last = end;
    out += m.kind === 'char' ? m.ch : m.kind === 'code' ? m.code : m.kind === 'br' ? ' ' : plainAt(m.kind === 'picture' ? m.alt : m.kind === 'link' ? m.label : m.text, depth + 1);
  }
  return out + t.slice(last);
}

const ITEM = /^(\s*)(?:([-*+])|(\d{1,9}[.)]))\s+(.*)$/;
/** A table's divider row, as /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/ tests it, cell by cell. */
const isDivider = (line: string) => {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').every(c => /^:?-+:?$/.test(c.trim()));
};

/** A table row's cells; `\|` is a bar in the text. */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map(c => c.trim().replace(/\\\|/g, '|'));

/** Quotes inside quotes past this many are text. */
const MAX_QUOTES = 20;
/** A row of more cells than this starts no table, and past this many cells a table's rows are text: every row is filled up to the width of the first. */
const MAX_COLUMNS = 200;
const MAX_CELLS = 20_000;

/** A paragraph of the document, which may be a list, a table or a quote. */
export const blockHTML = (text: string): string => blockAt(text, 0);

function blockAt(text: string, depth: number): string {
  const lines = text.split('\n');
  let out = '';
  let para: string[] = [];
  let items: { depth: number; n: string | undefined; text: string }[] = [];
  let indents: number[] = [];
  const flush = () => {
    if (para.length) out += `<div>${inlineHTML(para.join('\n').trim())}</div>`;
    if (items.length) out += `<ul>${items.map(i => `<li class="d${Math.min(i.depth, 4)}"><span class="mk">${i.n ? esc(i.n) : '•'}</span><span>${inlineHTML(i.text)}</span></li>`).join('')}</ul>`;
    para = [];
    items = [];
    indents = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.includes('|') && lines[i + 1]?.includes('|') && isDivider(lines[i + 1]!) && cells(line).length <= MAX_COLUMNS) {
      flush();
      const head = cells(line);
      const last = i + 1 + Math.floor(MAX_CELLS / head.length);
      const row = (tag: string, cs: string[]) => `<tr>${head.map((_, c) => `<${tag}>${inlineHTML(cs[c] ?? '')}</${tag}>`).join('')}</tr>`;
      out += `<div class="tbl"><table><thead>${row('th', head)}</thead><tbody>`;
      for (i += 2; i < lines.length && i <= last && lines[i]!.includes('|'); i++) out += row('td', cells(lines[i]!));
      out += '</tbody></table></div>';
      i--;
      continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
      out += '<hr>';
      continue;
    }
    if (depth < MAX_QUOTES && /^\s*>/.test(line)) {
      flush();
      const from = i;
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]!)) i++;
      out += `<blockquote>${blockAt(lines.slice(from, i + 1).map(l => l.replace(/^\s*> ?/, '')).join('\n'), depth + 1)}</blockquote>`;
      continue;
    }
    const li = ITEM.exec(line);
    if (li) {
      if (para.length) flush();
      const at = li[1]!.length;
      // A list whose first item is indented goes on from one above it, past a blank line.
      if (!indents.length && at >= 2) indents.push(0);
      while (indents.length && indents.at(-1)! > at) indents.pop();
      if (indents.at(-1) !== at) indents.push(at);
      items.push({ depth: indents.length - 1, n: li[3], text: li[4]! });
    } else if (items.length) items.at(-1)!.text += `\n${line.trim()}`;
    else para.push(line);
  }
  flush();
  return out;
}

/**
 * The code blocks in a run of text between two nodes, which the parser keeps as text. The fence lines of a
 * Specfit block are such text too, with the block itself a node: the opening one ends the run, the closing one begins it.
 */
export function codeHTML(text: string, afterBlock: boolean): string {
  const lines = text.split(/\r?\n/);
  let out = '';
  for (let i = afterBlock ? 1 : 0; i < lines.length; i++) {
    const open = FENCE_RE.exec(lines[i]!);
    if (!open) continue;
    const from = i + 1;
    const mark = open[1]!;
    const closes = (l: string) => /^(`+|~+)\s*$/.test(l) && l[0] === mark[0] && l.trimEnd().length >= mark.length;
    for (i = from; i < lines.length && !closes(lines[i]!); i++);
    const code = lines.slice(from, i).join('\n');
    const lang = /^\s*([\w+#-]+)/.exec(open[2]!)?.[1];
    if (lang === 'mermaid' && code.trim()) {
      // Drawn by ui/mermaid.ts, which then folds the source.
      out += `<figure class="code mmd"><div class="mmd-svg"></div><details open><summary class="mono">mermaid</summary><pre tabindex="0">${esc(code)}</pre></details></figure>`;
      continue;
    }
    if (code.trim()) out += `<figure class="code">${lang ? `<figcaption class="mono">${esc(lang)}</figcaption>` : ''}<pre tabindex="0">${esc(code)}</pre></figure>`;
  }
  return out;
}
