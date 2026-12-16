// The local server for one design: JSON routes over DesignStore, a file watcher that
// turns any change to design.md into an SSE `doc` event, and the page.
//
// Local only: it binds 127.0.0.1, answers only requests addressed to the loopback
// host (so a DNS-rebinding page cannot read it), and every write must come from the
// server's own origin. The watcher compares design.md's hash with the last one it
// announced, so a write the server made itself fires one event, not two, and a hand
// edit becomes a "manual edit" version through DesignStore.read().
//
// The page is ui/main.ts bundled by Bun.build on the first request, with
// ui/styles.css inlined. The ER layout lives in .layout.json beside design.md and
// never in the design itself.
//
// POST /api/apply starts one apply round (src/agent.ts) and answers 202 at once; a
// second one while it runs is 409 busy. The round streams over SSE: `apply:start`
// (its comment ids), `apply:line` (the agent's output), `apply:preview` (the working
// copy as it changes, settled and throttled, never one that newly fails to parse),
// then `apply:done` or `apply:error`. The agent only ever writes its working copy in
// `.apply/`, which the watcher never reads, so the round makes exactly one version:
// its final commit. While it runs, comments can still be added (they wait for the
// next round); edits that would change what the round started from (undo, redo, a
// prose edit, editing or deleting one of its comments) are refused 409.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import type { Server as BunServer } from 'bun';
import { applyRound, cliName, defaultConfig, installCleanup, loadConfig, readWorking, unrestricted, WorkingCopyError, type AgentConfig, type ApplyResult } from './agent.ts';
import { checkDoc, relatedOf } from './check.ts';
import { diffDocs } from './diff.ts';
import { targetsOf } from './ids.ts';
import { isBlock, type DesignDoc, type Prose } from './model.ts';
import { parseDoc, serializeDoc } from './parse/doc.ts';
import { atomicWrite, DesignStore, StaleError, type VersionEntry } from './store.ts';

export const DEFAULT_PORT = 4870;
const PORT_TRIES = 20;
const DEBOUNCE_MS = 80;
/** A change is taken once two reads this far apart agree, so a half-written file is not recorded. */
const SETTLE_MS = 50;
/** The working copy is read this often during a round; a preview goes out once two reads agree, so at most ~3 a second. */
const PREVIEW_POLL_MS = 300;
const MAX_LINE = 400;
const KEEP_LINES = 40;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const HOST = '127.0.0.1';
const UI_DIR = join(import.meta.dir, '..', 'ui');

/** blockId → table → top-left corner, as the page saved it. */
export type ErLayout = Record<string, Record<string, { x: number; y: number }>>;

function parseLayout(v: unknown): ErLayout {
  const bad = () => new HttpError(400, 'layout must map block ids to tables to {x, y} numbers');
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad();
  const out: ErLayout = {};
  for (const [block, tables] of Object.entries(v)) {
    if (!tables || typeof tables !== 'object' || Array.isArray(tables)) throw bad();
    out[block] = {};
    for (const [table, p] of Object.entries(tables as Record<string, unknown>)) {
      const { x, y } = (p ?? {}) as { x?: unknown; y?: unknown };
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) throw bad();
      out[block]![table] = { x: Math.round(x), y: Math.round(y) };
    }
  }
  return out;
}

const FONT_TYPE: Record<string, string> = { woff2: 'font/woff2', ttf: 'font/ttf' };
/** A bundled font (ui/fonts); the route's pattern admits only plain file names in the two family folders. */
async function fontFile(family: string, name: string, ext: string): Promise<Response> {
  const f = Bun.file(join(UI_DIR, 'fonts', family, name));
  if (!(await f.exists())) throw new HttpError(404, 'no such font');
  return new Response(f, { headers: { 'content-type': FONT_TYPE[ext]!, 'cache-control': 'max-age=86400' } });
}

let bundle: Promise<string> | undefined;
/** ui/main.ts as one browser script. Built once per process. */
function uiScript(): Promise<string> {
  bundle ??= Bun.build({ entrypoints: [join(UI_DIR, 'main.ts')], target: 'browser', minify: true }).then(async r => {
    if (!r.success) throw new Error(r.logs.map(l => String(l)).join('\n'));
    return (await r.outputs[0]!.text()).replace(/<\/(script)/gi, '<\\/$1');
  });
  bundle.catch(() => (bundle = undefined));
  return bundle;
}

/** A design name is one plain path segment: no separators, no leading dot. */
export const isDesignName = (name: string) => /^[\w-][\w.-]*$/.test(name);

export interface SpecfitServer {
  url: string;
  stop(): Promise<void>;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// DesignDoc carries Sets (fromCode) and the diff is a Map; JSON has neither.
const toJson = (_: string, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, toJson), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const fail = (status: number, error: string) => json({ error }, status);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function body(req: Request): Promise<Record<string, unknown>> {
  let b: unknown;
  try {
    b = await req.json();
  } catch {
    throw new HttpError(400, 'body is not JSON');
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'body is not a JSON object');
  return b as Record<string, unknown>;
}

const nonEmptyText = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${field} must be a non-empty string`);
  return v;
};

/** A target is one token of the marker's space-separated, double-quoted `target` attribute. */
function targets(v: unknown): string[] {
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list) || !list.every(t => typeof t === 'string' && /^[^\s"]+$/.test(t))) {
    throw new HttpError(400, 'target must be a target string or a list of them');
  }
  return list as string[];
}

const blockOf = (t: string) => (t.includes('#') ? t.slice(0, t.indexOf('#')) : t);
/** `erd:core#bookings` covers `erd:core#bookings.status`; `openapi:api#postBookings` covers `…@409`. */
const covers = (a: string, b: string) => a === b || b.startsWith(`${a}.`) || b.startsWith(`${a}@`) || a.startsWith(`${b}.`) || a.startsWith(`${b}@`);

export interface ChangeGroup {
  /** The comment the changes answer; null for changes no comment points at. */
  src: string | null;
  items: { target: string; kind: 'new' | 'mod' | 'del'; collateral: boolean }[];
  /** The comment came back as a question: nothing of it changed. */
  question?: true;
}

/**
 * An apply version's changes, grouped by the comment they answer: a change on (or
 * inside) a comment's target, then one in the same block, belongs to it; one in a
 * view linked to the target is that comment's collateral (to the comment that names
 * it, when several are linked); anything else is a group of its own. A heuristic for
 * reading the round, not a record of what the agent meant. Null for a version that is
 * not an apply round.
 */
export function groupChanges(doc: DesignDoc, before: DesignDoc | null, diff: Map<string, 'new' | 'mod' | 'del'>, note: string): ChangeGroup[] | null {
  const m = /^apply ((?:c\d+)(?:,c\d+)*)$/.exec(note);
  if (!m) return null;
  const ids = m[1]!.split(',');
  const comments = ids.map(id => doc.comments.find(c => c.id === id) ?? before?.comments.find(c => c.id === id)).filter(c => c !== undefined);
  const groups = new Map<string | null, ChangeGroup>(comments.map(c => [c.id, { src: c.id, items: [] }]));
  const related = (t: string) => [...relatedOf(doc, t), ...(before ? relatedOf(before, t) : [])];
  for (const [target, kind] of diff) {
    let src: string | null = null;
    let collateral = true;
    const direct = comments.find(c => c.target.some(t => covers(t, target)));
    const sameBlock = direct ?? comments.find(c => c.target.some(t => blockOf(t) === blockOf(target)));
    if (sameBlock) {
      src = sameBlock.id;
      collateral = false;
    } else {
      // Several comments can reach the same element through a shared table; the one that names it (409, status) wins.
      const linked = comments.filter(c => c.target.some(t => related(t).some(r => covers(r, target))));
      const last = target.split(/[#.@:]/).at(-1) ?? '';
      const named = last.length > 1 ? linked.find(c => c.text.toLowerCase().includes(last.toLowerCase())) : undefined;
      if (linked.length) src = (named ?? linked[0]!).id;
    }
    if (!groups.has(src)) groups.set(src, { src, items: [] });
    groups.get(src)!.items.push({ target, kind, collateral });
  }
  const asked = new Set(doc.questions.map(q => q.for));
  return [...groups.values()].flatMap(g => {
    if (g.items.length) return [g];
    return g.src && asked.has(g.src) ? [{ ...g, question: true as const }] : [];
  });
}

/** The doc with prose `id`'s text replaced, or an HttpError when that would change anything else. */
function editProse(doc: DesignDoc, id: string, input: string): string {
  const i = doc.parts.findIndex(p => p.type === 'node' && !isBlock(p.node) && p.node.id === id);
  if (!id || i < 0) throw new HttpError(404, `no heading or paragraph ${id}`);
  const node = (doc.parts[i] as { node: Prose }).node;
  const text = input.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!text.trim()) throw new HttpError(400, 'text is empty');
  const idLine = /^<!-- @id \S+ -->[ \t]*\r?\n/.exec(node.raw)?.[0] ?? '';
  const eol = /\r?\n$/.exec(node.raw)?.[0] ?? '';
  const raw = idLine + (node.type === 'h' ? `${'#'.repeat(node.depth ?? 2)} ${text}` : text) + eol;
  const parts = [...doc.parts];
  parts[i] = { type: 'node', node: { ...node, text, raw } };
  const md = serializeDoc({ ...doc, parts });
  // A blank line, a fence, a heading or a marker in the text would add or split
  // nodes; that is not a small edit. Reparse and require the same shape.
  const after = parseDoc(md);
  const same = after.nodes.find(n => !isBlock(n) && n.id === id) as Prose | undefined;
  if (
    after.nodes.length !== doc.nodes.length ||
    after.comments.length !== doc.comments.length ||
    after.questions.length !== doc.questions.length ||
    !same ||
    same.type !== node.type ||
    same.text !== text
  ) {
    throw new HttpError(400, node.type === 'h' ? 'a heading is one line of text' : 'the text would change the document structure');
  }
  return md;
}

export function startServer(opts: { root: string; name: string; port?: number }): SpecfitServer {
  if (!isDesignName(opts.name)) throw new Error(`not a design name: ${opts.name}`);
  const dir = join(opts.root, 'design', opts.name);
  const mdPath = join(dir, 'design.md');
  const store = new DesignStore(dir);
  store.ensureIds();

  const config = (): AgentConfig & { configError?: string } => {
    try {
      return loadConfig(dir);
    } catch (e) {
      return { ...defaultConfig(), configError: e instanceof Error ? e.message : String(e) };
    }
  };
  /** What the page needs to know about the agent: its name, how to log in, and whether its command is sandboxed. */
  const pageConfig = () => {
    const c = config();
    const cmd = cliName(c.agent.command);
    return { ...c, agentName: cmd === 'claude' ? 'Claude Code' : cmd === 'codex' ? 'Codex' : cmd, unrestricted: unrestricted(c) };
  };

  // The apply round in progress, if any.
  interface Round {
    ids: string[];
    /** Every comment in design.md when the round started: changing any of them makes the round stale. */
    known: Set<string>;
    at: string;
    lines: string[];
    poll?: ReturnType<typeof setInterval>;
    /** Stops the agent: the preview found a working copy it will not read. */
    stop: AbortController;
  }
  let round: Round | null = null;
  const roundState = () => (round ? { ids: round.ids, known: [...round.known], at: round.at, lines: round.lines } : null);
  const notDuringRound = (what: string) => {
    if (round) throw new HttpError(409, `the agent is applying comments; ${what} when the round ends`);
  };
  /** A comment the round started with is frozen until it ends; one added since is the captain's to change. */
  const notInRound = (id: string, what: string) => {
    if (round?.ids.includes(id)) throw new HttpError(409, `comment ${id} is being applied; ${what} it when the round ends`);
    if (round?.known.has(id)) throw new HttpError(409, `comment ${id} was in design.md when the round started; ${what} it when the round ends`);
  };

  const layoutPath = join(dir, '.layout.json');
  const readLayout = (): ErLayout => {
    if (!existsSync(layoutPath)) return {};
    try {
      return parseLayout(JSON.parse(readFileSync(layoutPath, 'utf8')));
    } catch {
      return {};
    }
  };

  const view = (md: string, version: number, history: VersionEntry[]) => {
    const doc = parseDoc(md);
    const at = history.findIndex(h => h.v === version);
    const prev = at > 0 ? parseDoc(store.readVersion(history[at - 1]!.v)) : null;
    const related: Record<string, string[]> = {};
    for (const t of targetsOf(doc).keys()) {
      const r = relatedOf(doc, t);
      if (r.length) related[t] = r;
    }
    const diff = prev ? diffDocs(prev, doc) : new Map<string, 'new' | 'mod' | 'del'>();
    return {
      name: opts.name,
      path: `design/${opts.name}/design.md`,
      doc,
      issues: checkDoc(doc),
      version,
      diff,
      changes: at >= 0 ? groupChanges(doc, prev, diff, history[at]!.note) : null,
      history,
      config: pageConfig(),
      related,
      layout: readLayout(),
      apply: roundState(),
    };
  };

  /** The working copy as the page draws it: the doc, its issues and links, and what it changed so far. */
  const previewOf = (base: DesignDoc, doc: DesignDoc) => {
    const related: Record<string, string[]> = {};
    for (const t of targetsOf(doc).keys()) {
      const r = relatedOf(doc, t);
      if (r.length) related[t] = r;
    }
    return { doc, issues: checkDoc(doc), diff: diffDocs(base, doc), related };
  };
  const blockKeys = (d: DesignDoc, broken: boolean) => new Set(d.nodes.filter(isBlock).filter(b => !broken || b.error).map(b => `${b.kind}:${b.id}`));
  /**
   * A working copy worth drawing: no block broken that parsed at the start, and no
   * block gone. A file caught half-written fails one or the other; so does an agent
   * midway through rewriting a block, or removing one (rare in a round). Either way
   * the preview waits, and the round's result shows the final state.
   */
  const drawable = (doc: DesignDoc, base: { all: Set<string>; broken: Set<string> }) => {
    const all = blockKeys(doc, false);
    return [...blockKeys(doc, true)].every(b => base.broken.has(b)) && [...base.all].every(b => all.has(b));
  };

  /** Polls the working copy; a settled change that parses as well as the start did goes out as `apply:preview`. */
  const watchWorkingCopy = (r: Round, work: string) => {
    let sent: string;
    let base: DesignDoc;
    let blocks: { all: Set<string>; broken: Set<string> };
    try {
      sent = readWorking(work) ?? '';
      base = parseDoc(sent);
      blocks = { all: blockKeys(base, false), broken: blockKeys(base, true) };
    } catch (e) {
      console.error('specfit: no preview for this round:', e);
      return;
    }
    let last = sent;
    r.poll = setInterval(() => {
      try {
        let text: string | null;
        try {
          text = readWorking(work);
        } catch (e) {
          if (!(e instanceof WorkingCopyError)) return; // mid-replace, or the round just ended
          clearInterval(r.poll);
          r.stop.abort(e);
          return;
        }
        if (text === null) return;
        const settled = text === last;
        last = text;
        if (!settled || text === sent) return;
        const doc = parseDoc(text);
        if (!drawable(doc, blocks)) return;
        sent = text;
        if (round === r) broadcast('apply:preview', previewOf(base, doc));
      } catch (e) {
        console.error('specfit: preview failed:', e);
      }
    }, PREVIEW_POLL_MS);
  };

  const startRound = (): { ids: string[]; known: string[] } => {
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    if (round) throw new HttpError(409, 'busy: a round is already running; new comments wait for the next one');
    const startDoc = store.read().doc;
    if (!startDoc.comments.some(c => c.status === 'open')) throw new HttpError(409, 'no open comment to apply');
    installCleanup();
    const r: Round = { ids: [], known: new Set(startDoc.comments.map(c => c.id)), at: new Date().toISOString(), lines: [], stop: new AbortController() };
    round = r;
    const end = (event: 'apply:done' | 'apply:error', data: unknown) => {
      clearInterval(r.poll);
      if (round !== r) return;
      round = null;
      try {
        changed();
      } catch (e) {
        console.error('specfit:', e);
      }
      broadcast(event, data);
    };
    applyRound(store, cfg, {
      signal: r.stop.signal,
      onStart: (ids, work) => {
        r.ids = ids;
        broadcast('apply:start', { ids, known: [...r.known], at: r.at });
        watchWorkingCopy(r, work);
      },
      onLine: l => {
        const line = l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l;
        r.lines = [...r.lines, line].slice(-KEEP_LINES);
        broadcast('apply:line', { line });
      },
    })
      .then((res: ApplyResult) => {
        if (res.ok) {
          end('apply:done', res);
        } else {
          end('apply:error', { reason: res.reason, detail: res.detail, loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command), timing: res.timing });
        }
      })
      .catch((e: unknown) => {
        console.error('specfit: the apply round failed:', e);
        end('apply:error', { reason: 'internal', detail: e instanceof Error ? e.message : String(e), loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command) });
      });
    // applyRound runs synchronously up to the agent's start, so the ids are known here
    // (empty when it ended before starting one; its result then follows over SSE).
    return { ids: r.ids, known: [...r.known] };
  };

  // SSE clients, and the hash of design.md as last announced to them.
  const enc = new TextEncoder();
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const broadcast = (event: string, data: unknown) => {
    const chunk = enc.encode(`event: ${event}\ndata: ${JSON.stringify(data, toJson)}\n\n`);
    for (const c of clients) {
      try {
        c.enqueue(chunk);
      } catch {
        clients.delete(c);
      }
    }
  };
  let announced = store.read().hash;
  /** Reads (and so records a hand edit as a version), then tells the page. */
  const changed = () => {
    const r = store.read();
    announced = r.hash;
    broadcast('doc', { version: r.version, hash: r.hash });
    return r.version;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let candidate: string | undefined;
  const onFileChange = () => {
    timer = undefined;
    let text: string;
    try {
      text = readFileSync(mdPath, 'utf8');
    } catch {
      return; // mid-replace by an editor; the next event brings it back
    }
    const h = sha(text);
    if (h === announced) {
      candidate = undefined;
      return;
    }
    // A writer that truncates and then writes can be caught in between, and the
    // event for its second half may never come: wait until the content holds still.
    // A writer that pauses longer than SETTLE_MS between the two can still be recorded
    // half-written as a "manual edit"; its finished write then becomes the next version.
    // DesignStore.read() never writes design.md back, so the writer's content is not lost.
    if (h !== candidate) {
      candidate = h;
      timer = setTimeout(onFileChange, SETTLE_MS);
      return;
    }
    candidate = undefined;
    try {
      changed();
    } catch (e) {
      console.error(`specfit: could not read ${mdPath}:`, e);
    }
  };
  const watcher = watch(dir, () => {
    clearTimeout(timer);
    timer = setTimeout(onFileChange, DEBOUNCE_MS);
  });
  watcher.on('error', e => console.error(`specfit: stopped watching ${dir}:`, e));

  const events = (req: Request, srv: BunServer<undefined>) => {
    srv.timeout(req, 0);
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        ctl = c;
        clients.add(c);
        c.enqueue(enc.encode(': connected\n\n'));
      },
      cancel() {
        clients.delete(ctl);
      },
    });
    req.signal.addEventListener('abort', () => clients.delete(ctl));
    return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } });
  };

  const page = async () => {
    const [js, css] = await Promise.all([uiScript(), Bun.file(join(UI_DIR, 'styles.css')).text()]);
    const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    return new Response(
      `<!doctype html>\n<html lang="${esc(config().lang)}"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
        `<title>Specfit · ${esc(opts.name)}</title><style>${css}</style></head>` +
        `<body><div id="app"></div><script type="module">${js}</script></body></html>\n`,
      { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    );
  };

  type Handler = (req: Request, m: RegExpExecArray, srv: BunServer<undefined>) => Response | Promise<Response>;
  const routes: [RegExp, Partial<Record<string, Handler>>][] = [
    [/^\/$/, { GET: page }],
    [/^\/fonts\/(geist|newsreader)\/([\w-]+\.(woff2|ttf))$/, { GET: (_, m) => fontFile(m[1]!, m[2]!, m[3]!) }],
    [/^\/api\/doc$/, { GET: () => {
      const r = store.read();
      return json(view(r.md, r.version, store.history()));
    } }],
    [/^\/api\/version\/(\d+)$/, { GET: (_, m) => {
      const v = Number(m[1]);
      const history = store.history();
      if (!history.some(h => h.v === v)) throw new HttpError(404, `no version ${v}`);
      return json(view(store.readVersion(v), v, history));
    } }],
    [/^\/api\/events$/, { GET: (req, _, srv) => events(req, srv) }],
    [/^\/api\/layout$/, {
      GET: () => json(readLayout()),
      PUT: async req => {
        const layout = parseLayout(await body(req));
        atomicWrite(layoutPath, JSON.stringify(layout, null, 2) + '\n');
        return json(layout);
      },
    }],
    [/^\/api\/comments$/, { POST: async req => {
      const b = await body(req);
      const target = targets(b.target);
      const text = nonEmptyText(b.text, 'text');
      const comment = store.addComment(target, text);
      return json({ comment, version: changed() }, 201);
    } }],
    [/^\/api\/comments\/([^/]+)$/, {
      PATCH: async (req, m) => {
        const text = nonEmptyText((await body(req)).text, 'text');
        const id = decodeURIComponent(m[1]!);
        if (!store.read().doc.comments.some(c => c.id === id)) throw new HttpError(404, `no comment ${id}`);
        notInRound(id, 'edit');
        store.updateComment(id, text);
        return json({ version: changed() });
      },
      DELETE: (_, m) => {
        const id = decodeURIComponent(m[1]!);
        if (!store.read().doc.comments.some(c => c.id === id)) throw new HttpError(404, `no comment ${id}`);
        notInRound(id, 'delete');
        store.deleteComment(id);
        return json({ version: changed() });
      },
    }],
    [/^\/api\/undo$/, { POST: () => {
      notDuringRound('undo');
      if (store.undo() === null) throw new HttpError(409, 'nothing to undo');
      return json({ version: changed() });
    } }],
    [/^\/api\/redo$/, { POST: () => {
      notDuringRound('redo');
      if (store.redo() === null) throw new HttpError(409, 'nothing to redo');
      return json({ version: changed() });
    } }],
    [/^\/api\/prose\/([^/]+)$/, { POST: async (req, m) => {
      const text = (await body(req)).text;
      if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
      const id = decodeURIComponent(m[1]!);
      notDuringRound('edit the text');
      const cur = store.read();
      store.writeMd(editProse(cur.doc, id, text), `edit ${id}`, { expectHash: cur.hash });
      return json({ version: changed() });
    } }],
    [/^\/api\/apply$/, { POST: () => json(startRound(), 202) }],
    // Wired in Task 7.
    [/^\/api\/import$/, { POST: () => fail(501, 'import is not wired yet') }],
  ];

  const handle = async (req: Request, srv: BunServer<undefined>): Promise<Response> => {
    const host = req.headers.get('host') ?? '';
    if (host !== `${HOST}:${srv.port}` && host !== `localhost:${srv.port}`) return fail(403, 'not a loopback host');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('origin') !== `http://${host}`) {
      return fail(403, 'writes must come from the Specfit page');
    }
    const path = new URL(req.url).pathname;
    for (const [re, methods] of routes) {
      const m = re.exec(path);
      if (!m) continue;
      const h = methods[req.method];
      if (!h) return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405, headers: { allow: Object.keys(methods).join(', '), 'content-type': 'application/json' } });
      try {
        return await h(req, m, srv);
      } catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.message);
        if (e instanceof StaleError) return fail(409, e.message);
        console.error('specfit:', e);
        return fail(500, e instanceof Error ? e.message : String(e));
      }
    }
    return fail(404, 'not found');
  };

  const serve = (port: number) => Bun.serve({ hostname: HOST, port, maxRequestBodySize: MAX_BODY_BYTES, fetch: handle });
  const first = opts.port ?? DEFAULT_PORT;
  let srv: BunServer<undefined> | undefined;
  for (let p = first; !srv; p++) {
    try {
      srv = serve(p);
    } catch (e) {
      const taken = (e as { code?: string }).code === 'EADDRINUSE';
      if (!taken || first === 0 || p - first + 1 >= PORT_TRIES) {
        watcher.close();
        throw e;
      }
    }
  }
  const server = srv;

  return {
    url: `http://${HOST}:${server.port}`,
    async stop() {
      watcher.close();
      clearTimeout(timer);
      clearInterval(round?.poll);
      for (const c of clients) {
        try {
          c.close();
        } catch {
          // already closed
        }
      }
      clients.clear();
      await server.stop(true);
    },
  };
}
