// One open design, as the server (src/server.ts) serves it under /d/<name>/: JSON routes
// over DesignStore, a file watcher that turns any change to design.md into an SSE `doc`
// event, and the page. Everything here belongs to that one design: its round, its SSE
// clients, its watchers. The server has checked the host and the origin before a
// request gets here, and hands over the path after /d/<name>.
//
// The watcher compares design.md's hash with the last one it announced, so a write the
// server made itself fires one event, not two, and a hand edit becomes a "manual edit"
// version through DesignStore.read().
//
// The page asks for everything by relative URL (`api/doc`, `fonts/…`), so it works under
// any design's address. It is ui/main.ts bundled by Bun.build on the first request, with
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
//
// POST /api/chat sends one chat message (src/chat.ts) the same way: 202, then
// `chat:start`, `chat:line`, `chat:preview`, then `chat:done` or `chat:error`. With Claude Code
// and its SDK the message is a turn of one open session (src/chat-session.ts); otherwise it is a
// round of its own. Chat and apply share the one round, and an apply round goes into the
// conversation too. A message sent while any round runs waits in a queue in memory, and is sent
// when its turn comes; after a turn that was stopped or failed the queue is held until
// POST /api/chat/queue/resume or the next message. DELETE /api/chat/queue/:id takes one out, and
// POST /api/chat/stop ends the turn (`at`, the start of the one meant, keeps a late stop from ending the next). `chat:queue` says what changed of the queue and the way chat runs. PUT /api/config picks the agent and its
// model; any change to a specfit.json, from there or by hand, goes out as `config`.
//
// GET /api/discuss gives the discussion about this design, and POST /api/discuss/… moves it on
// (src/discuss/controller.ts); every change goes out as `discuss`. It never takes the round, nor
// waits for it: nothing is written to design.md before POST /api/discuss/confirm adds comments.
//
// GET /api/export/:kind gives one export's text (src/export); POST /api/export/write
// writes them to the design's export/ and records the handoff version.
//
// POST /api/import (multipart: a `file`, or pasted `text` with `format` html|markdown)
// imports a document into this design while it is still empty (no block, no comment):
// the converted text is written at once as a version (src/importer.ts), and the answer
// is 202. The design-import agent stage then runs as the one round, like apply and
// chat: `import:start`, `import:line`, `import:preview`, then `import:done` or
// `import:error`. The page sends the file's content; the server never reads a path it
// is given, but for the optional `repo` field (an absolute path to a git work tree) and `branch`
// (default: the one checked out): linked to the design (src/link.ts) and read only from then on.
//
// /api/files lists, adds (multipart: `file` parts named by their relative path, `into`, `replace`; each file
// refused is named with `why` and a `code` the page words in its language), moves
// (PATCH {from, to}) and removes (DELETE {path}, to the trash) the design's own files (src/files.ts), 409 while a
// round runs; GET /api/files/view and /raw show and download one. Each change goes out as `files:changed`.
// POST /api/refs/review `{ url }` reviews a followed page's newer version (src/upstream.ts) as the
// one round, 202 at once: `review:start`, `review:line`, `review:preview`, then `review:done`
// (with how many "to confirm" comments it added) or `review:error`, and `refs:changed`.
//
// The Chat and Discuss agents have Claude Code's own tools in auto mode (src/agent-tools.ts). A call
// auto mode asks about waits for the person: it is an item of `permissions` (in GET /api/doc and every
// `permissions` event) until POST /api/permission `{ id, answer: allow|session|deny }` answers it, or its
// turn ends, which denies it. A call auto mode refused is an item too; answering it `allow` sends, in
// the same conversation, the person's word that they allow that call. It stays until answered, or
// until the conversation or the discussion is replaced.

import { dropEnd, isNewline } from './text.ts';
import { capDetail } from './text-cap.ts';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, watch, type FSWatcher } from 'node:fs';
import { basename, join } from 'node:path';
import type { Server as BunServer } from 'bun';
import { applyRound, cliName, defaultConfig, DesignGoneError, installCleanup, loadConfig, outsideWarning, readWorking, replyLang, sentLang, StoppedError, unrestricted, WorkingCopyError, writtenLang, type AgentConfig, type ApplyResult, type Lang } from './agent.ts';
import { chatSessions, chatTurn, type OpenChatSession } from './chat-session.ts';
import { appendChat, applyEndLine, applyStartLine, CHAT_VIEWS, chatRound, currentConversation, ensureConversation, ignoreChatLogs, newConversation, readChat, userLine, type ChatLine } from './chat.ts';
import { checkDoc, relatedOf } from './check.ts';
import { groupChanges } from './export/changes.ts';
import { addFiles, FILES_BUDGET, FilesError, fileSize, fileView, inside, listFiles, moveFile, removePath, taskFiles } from './files.ts';
import { discussController, type DiscussAgent } from './discuss/controller.ts';
import { EXPORT_KINDS, ExportPathError, exportText, isExportKind, writeExports } from './export/index.ts';
import { diffDocs } from './diff.ts';
import { HttpError, jsonObject } from './http.ts';
import { targetsOf } from './ids.ts';
import { isBlock, type DesignDoc, type Prose } from './model.ts';
import { tildePath } from './home.ts';
import { addLink, linkedPath, LinkError, readLinks, removeLinks, resolveLink, type Link } from './link.ts';
import { generateDesign } from './generate.ts';
import { PRD_FILE, prdMarkdown, readPrdDetailed, refreshSources, writePrd } from './prd.ts';
import { proposeScope } from './scope.ts';
import { checkRefs, livePages, reviewUpstream, seenSide, type CheckResult, type Pages } from './upstream.ts';
import { liveIssues, type Issues } from './issues.ts';
import { addRef, canonicalUrl, followable, readRefs, referencesMarkdown, refKind, removeRef, setFollow, setRole, setSeen, withReferences, type Seen } from './refs.ts';
import { parseDoc, serializeDoc } from './parse/doc.ts';
import { openPoints, readyComments } from './points.ts';
import { decisionRecords } from './discuss/log.ts';
import { exportedDesign, ImportError, importStage, prepareImport, seenOf, versioned, type ImportErrorCode, type ImportInput } from './importer.ts';
import { sdkOld, sdkState } from './sdk.ts';
import { allowText, type PermissionAnswer, type PermissionAsk, type PermissionDenied } from './agent-tools.ts';
import { atomicWrite, DesignStore, folderId, recordGone, StaleError, type VersionEntry } from './store.ts';

const DEBOUNCE_MS = 80;
/** A change is taken once two reads this far apart agree, so a half-written file is not recorded. */
const SETTLE_MS = 50;
/** The working copy is read this often during a round; a preview goes out once two reads agree, so at most ~3 a second. */
const PREVIEW_POLL_MS = 300;
/** How long stop() waits for a round it stopped to end. */
export const STOP_WAIT_MS = 3000;
const MAX_LINE = 400;
const KEEP_LINES = 40;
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
/** The path of a bundled font (ui/fonts) the pattern admits: two family folders, plain file names. */
export const FONT_PATH = /^\/fonts\/(geist|newsreader)\/([\w-]+\.(woff2|ttf))$/;
/** A bundled font (ui/fonts) for a path FONT_PATH matched. */
export async function fontFile(m: RegExpExecArray): Promise<Response> {
  const f = Bun.file(join(UI_DIR, 'fonts', m[1]!, m[2]!));
  if (!(await f.exists())) return fail(404, 'no such font');
  return new Response(f, { headers: { 'content-type': FONT_TYPE[m[3]!]!, 'cache-control': 'max-age=86400' } });
}

/** Mermaid (ui/vendor/mermaid), for the diagrams a document brings with it. */
export const MERMAID_PATH = '/vendor/mermaid.js';
/** elkjs (ui/vendor/elkjs), which lays out the Redis view. */
export const ELK_PATH = '/vendor/elk.js';
export const elkFile = () => new Response(Bun.file(join(UI_DIR, 'vendor', 'elkjs', 'elk.bundled.js')), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=86400' } });
export const mermaidFile = () => new Response(Bun.file(join(UI_DIR, 'vendor', 'mermaid', 'mermaid.min.js')), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=86400' } });

const bundles = new Map<string, Promise<string>>();
/** A page's script: `ui/<entry>` as one browser script. Built once per process. */
export function uiScript(entry = 'main.ts'): Promise<string> {
  let b = bundles.get(entry);
  if (!b) {
    b = Bun.build({ entrypoints: [join(UI_DIR, entry)], target: 'browser', minify: true }).then(async r => {
      if (!r.success) throw new Error(r.logs.map(l => String(l)).join('\n'));
      return (await r.outputs[0]!.text()).replace(/<\/(script)/gi, '<\\/$1');
    });
    b.catch(() => bundles.delete(entry));
    bundles.set(entry, b);
  }
  return b;
}

/** The stylesheet every page shares. */
export const uiStyles = () => Bun.file(join(UI_DIR, 'styles.css')).text();

/**
 * The headers of a page Specfit serves, with its Content-Security-Policy: the one inline module script
 * runs by its nonce, and nothing else does that is not from this server. Styles may be inline (the
 * page's own sheet, Mermaid's SVG). Pictures may be data: and blob: URLs (diagrams drawn for export).
 * `nonce`: the script tag's.
 */
export function pageHeaders(nonce: string, status = 200): ResponseInit {
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp } };
}

/** A fresh nonce for one page's script tag. */
export const pageNonce = () => randomBytes(16).toString('base64');

/** HTML-safe text for a page's `<title>` or attribute. */
export const escHtml = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Settles with `p`, or after `ms`, whichever is first; leaves no timer running. */
export const within = (p: Promise<unknown>, ms: number): Promise<void> =>
  new Promise(res => {
    const t = setTimeout(res, ms);
    void p.catch(() => {}).then(() => (clearTimeout(t), res()));
  });

export interface DesignApp {
  /** Answers a request for `path`, the part after `/d/<name>` (`/`, `/api/doc`). */
  handle(req: Request, path: string, srv: BunServer<undefined>): Promise<Response>;
  /** Whether the agent is at work on this design. */
  busy(): boolean;
  /**
   * Closes the design. A round in progress is stopped (its agent killed) and its end awaited, at most STOP_WAIT_MS.
   * With `gone`, the design is no longer at its path: nothing of the round is written, and its end is always awaited.
   */
  stop(opts?: { gone?: boolean }): Promise<void>;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// DesignDoc carries Sets (fromCode) and the diff is a Map; JSON has neither.
const toJson = (_: string, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, toJson), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' } });
export const fail = (status: number, error: string, code?: string) => json(code ? { error, code } : { error }, status);

const body = jsonObject;

const nonEmptyText = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${field} must be a non-empty string`);
  return v;
};

/** A path segment, decoded; a malformed escape (`%zz`) names nothing here, so 404. */
function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(404, 'not found');
  }
}

/** A target is one token of the marker's space-separated, double-quoted `target` attribute. */
function targets(v: unknown): string[] {
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list) || !list.every(t => typeof t === 'string' && /^[^\s"]+$/.test(t))) {
    throw new HttpError(400, 'target must be a target string or a list of them');
  }
  return list as string[];
}

/** The doc with prose `id`'s text replaced, or an HttpError when that would change anything else. */
function editProse(doc: DesignDoc, id: string, input: string): string {
  const i = doc.parts.findIndex(p => p.type === 'node' && !isBlock(p.node) && p.node.id === id);
  if (!id || i < 0) throw new HttpError(404, `no heading or paragraph ${id}`);
  const node = (doc.parts[i] as { node: Prose }).node;
  const text = dropEnd(input.replace(/\r\n?/g, '\n'), isNewline);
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

/** A design the page may import into: nothing structured in it yet (text alone is fine: an import that stopped early). */
const importable = (doc: DesignDoc) => !doc.nodes.some(isBlock) && !doc.comments.length && !doc.questions.length;

export const IMPORT_STATUS: Record<ImportErrorCode, number> = { later: 415, unsupported: 415, tooLarge: 413, empty: 400, notFile: 400, busy: 409, name: 400, exists: 409 };

/** The form of a POST /api/import body. */
export async function importForm(req: Request): Promise<FormData> {
  try {
    return await req.formData();
  } catch {
    throw new HttpError(400, 'send the document as multipart/form-data: a file, or pasted text');
  }
}

/** The document in an import form: its `file`, or pasted `text` (`format` html or markdown). Never a path. */
export async function importFormInput(form: FormData): Promise<ImportInput> {
  const file = form.get('file');
  if (file instanceof Blob && file.size) {
    return { filename: (file as File).name || 'upload', bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  const text = form.get('text');
  if (typeof text === 'string' && text.trim()) {
    const html = form.get('format') === 'html';
    return { filename: html ? 'pasted.html' : 'pasted.md', bytes: new TextEncoder().encode(text) };
  }
  throw new HttpError(400, 'send a file, or the text to import');
}

/** Opens the design `home`/`name`: its folder must exist, and the caller has checked the name. `here`: the command was given --here. */
export function startDesign(opts: { home: string; name: string; here?: boolean; discuss?: DiscussAgent; chat?: OpenChatSession; pages?: Pages; issues?: Issues }): DesignApp {
  const dir = join(opts.home, opts.name);
  const mdPath = join(dir, 'design.md');
  const store = new DesignStore(dir);
  store.ensureIds();
  try {
    ignoreChatLogs(opts.home);
  } catch (e) {
    console.error(`specfit: could not write ${join(opts.home, '.gitignore')}:`, e);
  }

  /** The settings every design shares. */
  const sharedConfig = join(opts.home, 'specfit.json');
  const config = (): AgentConfig & { configError?: string } => {
    try {
      return loadConfig(dir);
    } catch (e) {
      return { ...defaultConfig(), configError: e instanceof Error ? e.message : String(e) };
    }
  };
  /** What the page needs to know about the agent: its name and CLI, its models, how to log in, and whether its command is sandboxed. */
  const pageConfig = () => {
    const c = config();
    const cmd = cliName(c.agent.command);
    // The model menu: Claude Code with its models (the captain's list when it runs Claude), and Codex, which runs its own default.
    const agents = [
      { cli: 'claude', name: 'Claude Code', models: (cmd === 'claude' ? c.agent.models : undefined) ?? defaultConfig('claude').agent.models ?? [] },
      { cli: 'codex', name: 'Codex', models: (cmd === 'codex' ? c.agent.models : undefined) ?? [] },
    ];
    return { ...c, pageLang: writtenLang(dir), cli: cmd, agentName: cmd === 'claude' ? 'Claude Code' : cmd === 'codex' ? 'Codex' : cmd, unrestricted: unrestricted(c), agents, sharedFile: tildePath(sharedConfig) };
  };

  // The round in progress, if any: an apply round, a chat message or an import's agent stage.
  interface Round {
    kind: 'apply' | 'chat' | 'import' | 'generate' | 'review';
    /** The imported document, as kept in source/, and the repo files the agent got (`repo/<path>`). */
    file?: string;
    /** The reference whose change is reviewed. */
    url?: string;
    repo?: string[];
    /** The chat message: its text, selected element, view and conversation. */
    msg?: { text: string; target?: string; view: string; conversation: string };
    ids: string[];
    /** Every comment in design.md when the round started: changing any of them makes the round stale. */
    known: Set<string>;
    at: string;
    lines: string[];
    poll?: ReturnType<typeof setInterval>;
    /** Stops the agent: the preview found a working copy it will not read, or the design is closing. */
    stop: AbortController;
    /** Settles once the round has ended and been reported. */
    done?: Promise<void>;
  }
  let round: Round | null = null;
  const folder = folderId(dir);
  let gone = false;
  let closed = false;
  /** Whether this design is still the one at its path; a round that outlives it writes nothing there. */
  const intact = () => !gone && folderId(dir) === folder;
  const roundState = () => (round?.kind === 'apply' ? { ids: round.ids, known: [...round.known], at: round.at, lines: round.lines } : null);
  const chatState = () => (round?.kind === 'chat' ? { ...round.msg!, known: [...round.known], at: round.at, lines: round.lines } : null);
  const importState = () => (round?.kind === 'import' ? { file: round.file!, repo: round.repo ?? [], at: round.at, lines: round.lines } : null);
  const reviewState = () => (round?.kind === 'review' ? { url: round.url!, at: round.at, lines: round.lines } : null);
  const DOING: Record<Round['kind'], string> = { apply: 'applying comments', chat: 'working on a chat message', import: 'importing a document', generate: 'writing the design', review: "reviewing a page's change" };
  const doing = () => DOING[round?.kind ?? 'apply'];
  /** A request that was still arriving when the design closed starts no round: nobody would stop it. */
  const notClosed = () => {
    if (closed) throw new HttpError(409, 'Specfit is closing this design');
  };
  const notDuringRound = (what: string) => {
    if (round) throw new HttpError(409, `the agent is ${doing()}; ${what} when the round ends`);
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

  /** The agent proposing the pieces of the PRD (src/scope.ts), and how the last proposal or generate round failed. */
  let proposal: { running: boolean; error: { reason: string; detail: string } | null; stop?: AbortController } = { running: false, error: null };
  const announcePrd = () => broadcast('prd', prdView());
  /** Asks the agent for the pieces of work in the PRD; the page hears `prd` when it starts and ends. */
  const propose = (lang?: Lang) => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; ask again when it is done`);
    if (proposal.running) throw new HttpError(409, 'busy: the agent is reading the PRD already');
    if (!readPrdDetailed(dir).state) throw new HttpError(400, 'this design was not written from a PRD');
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    const stop = new AbortController();
    proposal = { running: true, error: null, stop };
    announcePrd();
    void proposeScope(dir, cfg, { lang: lang ?? cfg.lang, signal: stop.signal })
      .then(r => {
        proposal = { running: false, error: r.ok ? null : { reason: r.reason, detail: capDetail(r.detail) } };
      })
      .catch((e: unknown) => {
        console.error('specfit: the scope proposal failed:', e);
        proposal = { running: false, error: { reason: 'internal', detail: e instanceof Error ? e.message : String(e) } };
      })
      .finally(() => {
        if (!closed) announcePrd();
      });
    return prdView();
  };
  /** Where a PRD design stands, for the page; null for any other design. */
  const prdView = () => {
    const { state, problem } = readPrdDetailed(dir);
    if (problem) console.error(`specfit: ${tildePath(join(dir, PRD_FILE))} cannot be read: ${problem}`);
    if (!state) return null;
    const prds = readRefs(dir).filter(r => r.role === 'prd').map(r => r.url);
    const from = state.generatedFrom ?? [];
    const added = state.generated === null ? [] : prds.filter(u => !from.includes(u));
    const removed = state.generated === null ? [] : from.filter(u => !prds.includes(u));
    const stage = round?.kind === 'generate' ? ('generating' as const) : state.generated !== null ? ('designed' as const) : ('scope' as const);
    return {
      stage,
      /** Until the design is written, the PRD itself, as Markdown, so the page has it to read. */
      text: state.generated !== null ? null : prdMarkdown(dir, state).map(x => x.md.trim()).join('\n\n---\n\n') || null,
      pieces: state.pieces,
      scope: state.scope,
      generated: state.generated,
      proposing: proposal.running,
      error: proposal.error,
      /** PRD references added since the design was written, and whether the PRDs differ from then. */
      added,
      changed: added.length + removed.length > 0,
    };
  };
  /** Writes the design for the decided scope (src/generate.ts), as the design's round; the page hears `prd` as it starts and ends. */
  const startGenerate = (note: 'generate' | 'regenerate', lang: Lang, decisions: string[] = [], taken: { url: string; seen: Seen }[] = []) => {
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    installCleanup();
    const r: Round = { kind: 'generate', ids: [], known: new Set(), at: new Date().toISOString(), lines: [], stop: new AbortController() };
    round = r;
    proposal = { running: false, error: null };
    announcePrd();
    r.done = generateDesign(dir, cfg, {
      lang,
      note,
      decisions,
      taken,
      signal: r.stop.signal,
      onStart: work => watchWorkingCopy(r, work),
      onLine: l => {
        r.lines = [...r.lines, trimLine(l)].slice(-KEEP_LINES);
      },
    })
      .then(res => {
        if (res.ok) {
          warnOutside(res.outside);
          endRound(r, 'generate:done', { version: res.version, pending: res.pending, blocks: res.blocks, errors: res.errors, note });
        } else {
          proposal = { running: false, error: { reason: res.reason, detail: capDetail(res.detail) } };
          endRound(r, 'generate:error', { reason: res.reason, detail: capDetail(res.detail), loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command) });
        }
      })
      .catch((e: unknown) => {
        console.error('specfit: the generate round failed:', e);
        proposal = { running: false, error: { reason: 'internal', detail: e instanceof Error ? e.message : String(e) } };
        endRound(r, 'generate:error', { reason: 'internal', detail: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        if (!closed) announcePrd();
      });
    return prdView();
  };
  let refreshing = false;
  /** Reads the PRD references again and writes the design anew for the same scope, with what Discuss decided. */
  const regenerate = async (b: Record<string, unknown>) => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; regenerate when it is done`);
    if (proposal.running) throw new HttpError(409, 'busy: the agent is reading the PRD');
    const state = readPrdDetailed(dir).state;
    if (!state) throw new HttpError(400, 'this design was not written from a PRD');
    if (!state.scope) throw new HttpError(400, 'pick your part of the PRD first');
    if (refreshing) throw new HttpError(409, 'busy: the PRD pages are being read already');
    let fresh: Awaited<ReturnType<typeof refreshSources>>;
    refreshing = true;
    try {
      const pages = opts.pages ?? livePages;
      fresh = await refreshSources(dir, pages.read, pages.version, notClosed);
    } catch (e) {
      if (e instanceof ImportError) throw new HttpError(502, e.message);
      throw e;
    } finally {
      refreshing = false;
    }
    // The pages took a while: the design may have been closed (deleted, replaced) meanwhile.
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; regenerate when it is done`);
    writePrd(dir, { ...(readPrdDetailed(dir).state ?? state), sources: fresh.sources });
    const decisions = decisionRecords(dir).map(r => JSON.stringify({ question: r.title || r.question, answer: r.answer }));
    return { ...startGenerate('regenerate', sentLang(b.lang) ?? config().lang, decisions, fresh.seen), notes: fresh.notes };
  };
  /** The captain's part of the PRD: the pieces picked and a note; then the design is written for it. */
  const pickScope = (b: Record<string, unknown>) => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; try again when it is done`);
    if (proposal.running) throw new HttpError(409, 'busy: the agent is still reading the PRD');
    const state = readPrdDetailed(dir).state;
    if (!state) throw new HttpError(400, 'this design was not written from a PRD');
    if (!Array.isArray(b.picked) || !b.picked.every(x => typeof x === 'string')) throw new HttpError(400, 'picked must be a list of piece ids');
    if (typeof b.note !== 'string') throw new HttpError(400, 'note must be a string');
    const picked = [...new Set(b.picked as string[])];
    const unknown = picked.filter(id => !state.pieces?.some(p => p.id === id));
    if (unknown.length) throw new HttpError(400, `not a piece of this PRD: ${unknown.join(', ')}`);
    if (!picked.length && !b.note.trim()) throw new HttpError(400, 'pick a piece, or say in the note which part is yours');
    writePrd(dir, { ...state, scope: { picked, note: b.note.trim() } });
    return startGenerate('generate', sentLang(b.lang) ?? config().lang);
  };
  const folderOf = (l: Link) => basename(linkedPath(l)) || l.repo;
  /** The check of the followed pages that is running, and what the last one found. It writes no design.md, so it never takes the round. */
  let checking = false;
  let results: CheckResult[] = [];
  /** How many pages the running check covers, and how many of them it has done. */
  let total = 0;
  let done = 0;
  /** Pages to check once the running check ends: one followed again or added meanwhile. */
  let checkQueue: string[] = [];
  const checkStop = new AbortController();
  let checkDone: Promise<unknown> = Promise.resolve();
  const refsView = () => ({
    pages: readRefs(dir),
    checking,
    total,
    done,
    results,
    repos: readLinks(dir).map(l => ({ folder: folderOf(l), branch: l.branch })),
  });
  /**
   * Starts a check of the followed pages (only those in `only`) in the background. While one runs, the pages
   * named are checked when it ends; a check of every page is left to the one running.
   */
  const startCheck = (only?: string | string[]) => {
    if (closed) return false;
    const some = typeof only === 'string' ? [only] : only;
    if (checking) {
      if (some) checkQueue = [...new Set([...checkQueue, ...some])];
      return false;
    }
    checking = true;
    // A check of some pages keeps what the last one found for the others.
    results = some ? results.filter(r => !some.includes(r.url)) : [];
    total = readRefs(dir).filter(r => followable(r.kind) && r.follow && (!some || some.includes(r.url))).length;
    done = 0;
    broadcast('refs:changed', refsView());
    checkDone = checkRefs(dir, opts.pages ?? livePages, some, r => {
      results = [...results.filter(x => x.url !== r.url), r];
      done++;
      if (!closed) broadcast('refs:changed', refsView());
    }, checkStop.signal, opts.issues ?? liveIssues).catch(e => console.error('specfit:', e)).finally(() => {
      checking = false;
      // A check writes no design.md: the versions it took in reach the References section with the next write
      // (a change of the references, or a round, whose version carries the section as it is then).
      const next = checkQueue;
      checkQueue = [];
      if (!closed && !(next.length && startCheck(next))) broadcast('refs:changed', refsView());
    });
    return true;
  };
  /** Rewrites design.md's References section from the list, as one version; nothing to change, no version. */
  const syncReferences = (note = 'references') => {
    const cur = store.read();
    const next = withReferences(cur.md, referencesMarkdown(readRefs(dir), readLinks(dir)));
    if (next !== cur.md) store.writeMd(next, note, { expectHash: cur.hash });
    return changed();
  };
  /** Adds, removes or marks a reference: `{ url, prd? }` a page or Figma file, `{ repo, branch? }` a repo; a repo is removed by `{ folder, branch }`, as the page knows it. */
  const editRefs = (method: string, b: Record<string, unknown>) => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; change the references when it is done`);
    const url = b.url;
    if (url !== undefined && (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url.trim()))) throw new HttpError(400, 'url must be an http or https address');
    // A new issue is kept by its one address; one already kept is found by the address it was kept as.
    const u = typeof url === 'string' ? (method === 'POST' ? canonicalUrl(url.trim()) : url.trim()) : null;
    let toCheck: string | undefined;
    if (method === 'POST') {
      if (u) {
        // A PRD that is neither Figma nor an issue is a page, as it always was: a PRD reference not on Confluence is kept as a link (src/prd.ts).
        const kind = b.prd === true && refKind(u) === 'link' ? 'page' : refKind(u);
        addRef(dir, { url: u, kind, ...(b.prd === true && kind === 'page' ? { role: 'prd' as const } : {}) });
        if (followable(kind)) toCheck = u;
      }
      else if (typeof b.repo === 'string' && b.repo.trim()) {
        try {
          addLink(dir, resolveLink(b.repo.trim(), typeof b.branch === 'string' && b.branch.trim() ? b.branch.trim() : undefined));
        } catch (e) {
          if (e instanceof LinkError) throw new HttpError(400, e.message);
          throw e;
        }
      } else throw new HttpError(400, 'give a url, or a repo');
    } else if (method === 'PATCH') {
      const role = b.role === 'prd' || b.role === 'design' || b.role === null ? b.role : typeof b.prd === 'boolean' ? (b.prd ? 'prd' : null) : undefined;
      if (!u || (role === undefined && typeof b.follow !== 'boolean')) throw new HttpError(400, 'give a url and a role (prd, design or null), prd: true or false, or follow: true or false');
      const kind = readRefs(dir).find(r => r.url === u)?.kind ?? refKind(u);
      if ((kind === 'figma' || kind === 'link') && (role || (role === undefined && b.follow === true))) throw new HttpError(400, `${kind === 'figma' ? 'a Figma file' : 'a link'} is only a link; it has no role and is not followed`);
      if (kind === 'issue' && role) throw new HttpError(400, 'a GitHub issue has no role');
      // Following a page again starts from the version on Confluence then: what it saw before is forgotten and read anew.
      const again = role === undefined && b.follow === true && readRefs(dir).some(r => r.url === u && !r.follow);
      const ok = role !== undefined ? setRole(dir, u, role) : setFollow(dir, u, b.follow as boolean);
      if (!ok) throw new HttpError(404, `${u} is not a reference`);
      if (again) {
        // An issue keeps its snapshot: the next one is compared with it.
        if (kind !== 'issue') setSeen(dir, u, null, null);
        toCheck = u;
      }
    } else if (u) {
      if (!removeRef(dir, u)) throw new HttpError(404, `${u} is not a reference`);
    } else if (typeof b.folder === 'string' && typeof b.branch === 'string') {
      const l = readLinks(dir).find(k => folderOf(k) === b.folder && k.branch === b.branch);
      if (!l) throw new HttpError(404, `${b.folder} on ${b.branch} is not linked`);
      removeLinks(dir, linkedPath(l), l.branch);
    } else throw new HttpError(400, 'give a url, or a folder and a branch');
    const version = syncReferences();
    if (toCheck) startCheck(toCheck);
    return { version, refs: refsView() };
  };
  /** POST /api/refs/check: `{ url? }` one page, or every followed page. */
  const checkNow = (b: Record<string, unknown>) => {
    notClosed();
    if (b.url !== undefined && typeof b.url !== 'string') throw new HttpError(400, 'url must be a string');
    // One page or issue asked for during a check is checked when it ends; a check of all of them is the one running.
    if (checking && typeof b.url !== 'string') throw new HttpError(409, 'the followed pages are being checked', 'busy');
    startCheck(typeof b.url === 'string' ? b.url.trim() : undefined);
    return { refs: refsView() };
  };

  /** POST /api/refs/review: `{ url }` a reference with a newer version, reviewed as the design's round. */
  const startReview = (b: Record<string, unknown>) => {
    notClosed();
    if (typeof b.url !== 'string') throw new HttpError(400, 'url must be a string');
    const url = b.url.trim();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; review the change when it is done`, 'busy');
    const ref = readRefs(dir).find(r => r.url === url);
    if (!ref) throw new HttpError(404, `${url} is not a reference`);
    if (ref.latest === undefined || !ref.seen) throw new HttpError(400, `${url} has no newer version to review`);
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    installCleanup();
    const r: Round = { kind: 'review', url, ids: [], known: new Set(), at: new Date().toISOString(), lines: [], stop: new AbortController() };
    round = r;
    broadcast('review:start', { url, at: r.at });
    const fail = { url, loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command) };
    r.done = reviewUpstream(dir, cfg, url, opts.pages ?? livePages, {
      lang: replyLang(dir, sentLang(b.lang), cfg),
      signal: r.stop.signal,
      onStart: work => watchWorkingCopy(r, work),
      onLine: l => {
        const line = trimLine(l);
        r.lines = [...r.lines, line].slice(-KEEP_LINES);
        broadcast('review:line', { line });
      },
    })
      .then(res => endRound(r, res.ok ? 'review:done' : 'review:error', res.ok ? { url, version: res.version, added: res.added } : { reason: res.reason, detail: capDetail(res.detail), ...fail }))
      .catch((e: unknown) => {
        console.error('specfit: the review round failed:', e);
        endRound(r, 'review:error', { reason: 'internal', detail: e instanceof Error ? e.message : String(e), ...fail });
      })
      // No References write here: a review that made a version wrote the line in it, and one that made none
      // (no change to review, no comment) leaves the line for the next write, as a check does.
      .finally(() => {
        if (!closed) broadcast('refs:changed', refsView());
      });
    return { url, at: r.at };
  };

  /** The design's own files (src/files.ts): they change only while no round runs that reads them. */
  const filesTree = () => listFiles(dir);
  const filesChanged = () => {
    const tree = filesTree();
    broadcast('files:changed', { tree });
    return tree;
  };
  const filesGuard = () => {
    if (closed) throw new HttpError(409, 'Specfit is closing this design');
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; change the files when it is done`, 'busy');
  };
  const filesError = (e: unknown): never => {
    if (e instanceof FilesError) throw new HttpError(e.code === 'none' ? 404 : e.code === 'exists' || e.code === 'case' ? 409 : 400, e.message, e.code === 'case' ? 'case' : undefined);
    throw e;
  };
  const filePath = (req: Request): string => {
    const p = new URL(req.url).searchParams.get('path');
    if (!p) throw new HttpError(400, 'give the path of a file');
    return p;
  };
  const addUploaded = async (req: Request) => {
    filesGuard();
    const form = await importForm(req);
    const items: { path: string; bytes: Uint8Array }[] = [];
    for (const part of form.getAll('file')) {
      if (part instanceof Blob) items.push({ path: (part as File).name, bytes: new Uint8Array(await part.arrayBuffer()) });
    }
    if (!items.length) throw new HttpError(400, 'send at least one file');
    const into = form.get('into');
    const replace = form.get('replace');
    filesGuard();
    const res = addFiles(dir, items, typeof into === 'string' && into ? into : undefined, replace === '1' || replace === 'true', opts.home);
    return { ...res, tree: filesChanged() };
  };
  const moveUploaded = async (req: Request) => {
    const b = await body(req);
    const from = nonEmptyText(b.from, 'from');
    const to = nonEmptyText(b.to, 'to');
    filesGuard();
    try {
      moveFile(dir, from, to);
    } catch (e) {
      filesError(e);
    }
    return { tree: filesChanged() };
  };
  const removeFile = async (req: Request) => {
    const path = nonEmptyText((await body(req)).path, 'path');
    filesGuard();
    let trash = '';
    try {
      trash = removePath(dir, path, opts.home);
    } catch (e) {
      filesError(e);
    }
    return { trash: tildePath(trash), tree: filesChanged() };
  };
  const viewFile = (req: Request) => {
    try {
      return fileView(dir, filePath(req));
    } catch (e) {
      return filesError(e);
    }
  };
  const rawFile = (req: Request) => {
    const path = filePath(req);
    let at = '';
    try {
      fileSize(dir, path);
      at = inside(dir, path);
    } catch (e) {
      filesError(e);
    }
    const name = basename(path);
    const star = encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
    return new Response(Bun.file(at), {
      headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${star}`, 'x-content-type-options': 'nosniff' },
    });
  };
  /** GET /api/context: what of the design's files and issue snapshots a round hands the agent, and how much of the budget it is. */
  const contextView = () => {
    const { files } = taskFiles(dir, FILES_BUDGET);
    let bytes = 0;
    for (const v of files.values()) bytes += v.byteLength;
    return { read: [...files.keys()], bytes, budget: FILES_BUDGET.bytes };
  };
  /** GET /api/refs/view?url=: the saved source of a reference, as Markdown. */
  const viewRef = (req: Request) => {
    const url = new URL(req.url).searchParams.get('url');
    if (!url) throw new HttpError(400, 'give the address of a reference');
    const ref = readRefs(dir).find(r => r.url === url);
    if (!ref?.seen) throw new HttpError(404, `${url} is not a reference with a saved version`);
    try {
      return { md: seenSide(dir, ref.seen.source).md, version: ref.seen.version, url, ...(ref.issue ? { at: ref.issue.at } : {}) };
    } catch {
      throw new HttpError(404, `the saved version of ${url} cannot be read`);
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
      path: tildePath(mdPath),
      here: !!opts.here,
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
      chat: chatState(),
      permissions: perms,
      import: importState(),
      review: reviewState(),
      refs: refsView(),
      prd: prdView(),
      importable: importable(doc) && !existsSync(join(dir, PRD_FILE)),
      importAgain: round ? null : importAgainSource(),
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
        if (round === r) broadcast(`${r.kind}:preview`, previewOf(base, doc));
      } catch (e) {
        console.error('specfit: preview failed:', e);
      }
    }, PREVIEW_POLL_MS);
  };

  /** Ends round `r` (once): the page reads the committed state, then hears how it ended. */
  const endRound = (r: Round, event: string, data: unknown) => {
    clearInterval(r.poll);
    if (round !== r) return;
    round = null;
    if (r.kind === 'chat') turnOver('chat');
    try {
      if (intact()) changed();
    } catch (e) {
      console.error('specfit:', e);
    }
    broadcast(event, data);
    nextMessage();
  };
  /** Repo files that changed during a round with a confined agent: said in the terminal; the page says it in a strip. */
  const warnOutside = (paths: string[]) => {
    if (paths.length) console.error(`specfit: ${outsideWarning(dir, paths)}`);
  };
  const trimLine = (l: string) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l);
  /** A log write that fails is said on stderr; it never fails the round. */
  const log = (conversation: string, line: ChatLine) => {
    if (!intact()) return;
    try {
      appendChat(dir, conversation, line);
    } catch (e) {
      console.error('specfit: could not write the chat log:', e);
    }
  };

  const startRound = (): { ids: string[]; known: string[] } => {
    notClosed();
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    if (round) throw new HttpError(409, `busy: ${round.kind === 'apply' ? 'a round is already running; new comments wait for the next one' : `the agent is ${doing()}; apply when it is done`}`);
    const startDoc = store.read().doc;
    if (!readyComments(startDoc).length) throw new HttpError(409, openPoints(startDoc).length ? 'what is open waits for your decision; answer it in Discuss first' : 'no open comment to apply');
    installCleanup();
    const conversation = ensureConversation(dir);
    const r: Round = { kind: 'apply', ids: [], known: new Set(startDoc.comments.map(c => c.id)), at: new Date().toISOString(), lines: [], stop: new AbortController() };
    round = r;
    let logged = false;
    const end = (event: 'apply:done' | 'apply:error', data: unknown, res?: ApplyResult) => {
      // The conversation is the record of what was done: the round's result goes in it too.
      const { reason, detail } = data as { reason: string; detail: string };
      if (logged && round === r) log(conversation, res ? applyEndLine(res, cfg, r.lines) : { role: 'agent', kind: 'apply', text: '', error: { reason, detail }, at: new Date().toISOString() });
      endRound(r, event, data);
    };
    r.done = applyRound(store, cfg, {
      signal: r.stop.signal,
      onStart: (ids, work) => {
        r.ids = ids;
        log(conversation, applyStartLine(ids));
        logged = true;
        broadcast('apply:start', { ids, known: [...r.known], at: r.at });
        watchWorkingCopy(r, work);
      },
      onLine: l => {
        const line = trimLine(l);
        r.lines = [...r.lines, line].slice(-KEEP_LINES);
        broadcast('apply:line', { line });
      },
    })
      .then((res: ApplyResult) => {
        if (res.ok) {
          warnOutside(res.outside);
          end('apply:done', res, res);
        } else {
          end('apply:error', { reason: res.reason, detail: capDetail(res.detail), loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command), timing: res.timing }, res);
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

  // ---------------------------------------------------------------- chat

  interface Message {
    text: string;
    target?: string;
    view: string;
    /** The page's language. */
    lang?: Lang;
  }
  interface Queued extends Message { id: string; at: string }
  const sessions = chatSessions(opts.chat);
  /** The messages waiting for their turn, oldest first. `held`: they wait for the person; `cleared`: how many the last New chat dropped. */
  let queue: Queued[] = [];
  let held = false;
  let cleared = 0;
  let queued = 0;

  /** How chat runs and what waits: in GET /api/chat, its answers, and every `chat:queue`. */
  const chatInfo = () => {
    // A command of one's own stays a round of its own: only the plain name is the Claude Code the SDK runs.
    const plain = config().agent.command[0] === 'claude';
    const sdk = (opts.discuss?.state ?? sdkState)();
    const old = plain && sdk === 'absent' && !!(opts.discuss ? opts.discuss.old?.() : sdkOld());
    return { mode: plain && sdk === 'ready' ? ('session' as const) : ('round' as const), canInstall: plain && sdk === 'absent', ...(old ? { old } : {}), queue: { items: queue, held, cleared } };
  };
  let infoSent = JSON.stringify(chatInfo());
  const announceChat = () => {
    const info = chatInfo();
    if (closed || JSON.stringify(info) === infoSent) return;
    infoSent = JSON.stringify(info);
    broadcast('chat:queue', info);
  };

  /** Starts a message; `waited`: the place in the queue it comes from. */
  const runMessage = (m: Message, waited?: Queued): { conversation: string; at: string; known: string[] } => {
    const own = config();
    const cfg = { ...own, lang: replyLang(dir, m.lang, own) };
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    const conversation = ensureConversation(dir);
    const startDoc = store.read().doc;
    installCleanup();
    const msg = { text: m.text, ...(m.target ? { target: m.target } : {}), view: m.view, conversation };
    const r: Round = { kind: 'chat', msg, ids: [], known: new Set(startDoc.comments.map(c => c.id)), at: new Date().toISOString(), lines: [], stop: new AbortController() };
    round = r;
    const started = () => broadcast('chat:start', { ...msg, line: readChat(dir, conversation).at(-1) ?? null, known: [...r.known], at: r.at });
    const onLine = (l: string) => {
      const line = trimLine(l);
      r.lines = [...r.lines, line].slice(-KEEP_LINES);
      broadcast('chat:line', { line });
    };
    const failed = (data: { reason: string; detail: string; line: ChatLine | null }) => {
      // What waits may build on the message that failed, or fail the same way: the person decides.
      if (data.reason !== 'stopped') held = queue.length > 0;
      endRound(r, 'chat:error', { ...data, loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command) });
    };
    let base = startDoc;
    r.done = (
      chatInfo().mode === 'session'
        ? chatTurn(store, cfg, msg, sessions, {
            signal: r.stop.signal,
            onLine,
            onStart: doc => {
              base = doc;
              started();
            },
            onEdit: doc => broadcast('chat:preview', previewOf(base, doc)),
            onAsk: askPerm('chat'),
            onDenied: deniedPerm('chat'),
          })
        : chatRound(store, cfg, msg, {
            signal: r.stop.signal,
            onLine,
            onStart: work => {
              started();
              watchWorkingCopy(r, work);
            },
          })
    )
      .then(res => {
        if (res.ok) {
          warnOutside(res.outside);
          endRound(r, 'chat:done', { line: res.line, version: res.version, diff: res.diff, links: res.links, outside: res.outside, timing: res.timing });
          return;
        }
        let line = res.line ?? null;
        // Another process has the design, so the message never started: it waits on, or the log keeps it with the reason.
        if (res.reason === 'busy' && waited) queue = [waited, ...queue];
        else if (res.reason === 'busy') {
          log(conversation, userLine(msg));
          line = { role: 'agent', text: '', error: { reason: res.reason, detail: res.detail }, at: new Date().toISOString() };
          log(conversation, line);
        }
        failed({ reason: res.reason, detail: res.detail, line });
      })
      .catch((e: unknown) => {
        console.error('specfit: the chat round failed:', e);
        const detail = e instanceof Error ? e.message : String(e);
        const line: ChatLine = { role: 'agent', text: '', error: { reason: 'internal', detail }, at: new Date().toISOString() };
        if (round === r) log(conversation, line);
        failed({ reason: 'internal', detail, line });
      });
    return { conversation, at: r.at, known: [...r.known] };
  };

  /** Runs the next message that waits, when nothing else runs; one that cannot start stays, and the queue is held. */
  function nextMessage(): void {
    if (!closed && intact() && !round && !held && queue.length) {
      try {
        runMessage(queue[0]!, queue[0]);
        queue = queue.slice(1);
      } catch (e) {
        console.error('specfit: the next message could not start:', e);
        held = true;
      }
    }
    announceChat();
  }

  /** Sends a message, or queues it while something runs or waits. A new message lets a held queue go on. */
  const sendChat = (b: Record<string, unknown>) => {
    notClosed();
    const text = nonEmptyText(b.text, 'text');
    if (text.length > 20_000) throw new HttpError(400, 'text is longer than 20000 characters');
    const view = b.view;
    if (typeof view !== 'string' || !(CHAT_VIEWS as readonly string[]).includes(view)) throw new HttpError(400, `view must be one of ${CHAT_VIEWS.join(', ')}`);
    let target: string | undefined;
    if (b.target !== undefined && b.target !== null && b.target !== '') {
      // Several elements, space-separated as in a comment marker.
      if (typeof b.target !== 'string' || !/^[\w-]+:[^\s"]+(?: [\w-]+:[^\s"]+){0,19}$/.test(b.target)) throw new HttpError(400, 'target must be up to 20 target strings, separated by spaces');
      target = b.target;
    }
    const lang = sentLang(b.lang);
    const { configError } = config();
    if (configError) throw new HttpError(400, `specfit.json: ${configError}`);
    const m = { text, ...(target ? { target } : {}), view, ...(lang ? { lang } : {}) };
    cleared = 0;
    if (!round && !queue.length) {
      const r = runMessage(m);
      announceChat();
      return { ...r, queued: null, ...chatInfo() };
    }
    const item = { id: `q${++queued}`, ...m, at: new Date().toISOString() };
    queue = [...queue, item];
    held = false;
    nextMessage();
    return { conversation: ensureConversation(dir), queued: item, ...chatInfo() };
  };

  /** Ends the running message and holds the queue. `at` names the one meant: once it has ended, a late stop does nothing. */
  const stopChat = (at?: unknown) => {
    if (at !== undefined && typeof at !== 'string') throw new HttpError(400, 'at must be the time the message started');
    if (at !== undefined && (round?.kind !== 'chat' || round.at !== at)) return chatInfo();
    held = queue.length > 0;
    if (round?.kind === 'chat') round.stop.abort(new StoppedError('stopped'));
    announceChat();
    return chatInfo();
  };
  const resumeQueue = () => {
    notClosed();
    const { configError } = config();
    if (configError) throw new HttpError(400, `specfit.json: ${configError}`);
    held = false;
    nextMessage();
    return chatInfo();
  };
  const unqueue = (id: string) => {
    if (!queue.some(m => m.id === id)) throw new HttpError(404, `no message ${id} is waiting`);
    queue = queue.filter(m => m.id !== id);
    held &&= queue.length > 0;
    announceChat();
    return chatInfo();
  };
  /** A new conversation, with a new session. What waited was meant for the old one, so it is dropped, and the state says so. */
  const newChat = () => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; start a new conversation when it is done`);
    sessions.close();
    resetPerms('chat');
    [cleared, queue, held] = [queue.length, [], false];
    const conversation = newConversation(dir);
    announceChat();
    return { conversation, ...chatInfo() };
  };

  /** Imports a document into this (empty) design: stage 1 now, the agent stage as the round. See the file comment. */
  const startImport = async (req: Request) => {
    const form = await importForm(req);
    // A Confluence page given by its address is read here (20-40 s in Chrome), then imported as the file it becomes.
    const address = form.get('address');
    let input: ImportInput;
    if (typeof address === 'string' && address.trim()) {
      if (round) throw new HttpError(409, `busy: the agent is ${doing()}; import when it is done`);
      let page: Awaited<ReturnType<Pages['read']>>;
      try {
        page = await (opts.pages ?? livePages).read(address.trim(), () => {});
      } catch (e) {
        if (e instanceof ImportError) throw new HttpError(IMPORT_STATUS[e.code], e.message);
        throw e;
      }
      input = page.version !== null ? { ...page.input, filename: versioned(page.input.filename, page.version) } : page.input;
      form.set('ref', address.trim());
      if (page.version !== null) form.set('version', String(page.version));
      else form.delete('version');
    } else input = await importFormInput(form);
    notClosed();
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; import when it is done`);
    if (!importable(store.read().doc) || existsSync(join(dir, PRD_FILE))) {
      throw new HttpError(409, `${tildePath(dir)} already has diagrams or comments, so the page will not import over it; import into a new design with: specfit import <file> --name <new name>${opts.here ? ' --here' : ''}`);
    }
    // A page exported from Specfit carries its design.md: that is imported as it is, whatever the form says it is.
    const asIs = exportedDesign(input);
    const kind = asIs ? 'design' : form.get('kind') === 'prd' ? 'prd' : 'design';
    // Repo rows: each `repo` with the `branch` at the same place; an empty row is none.
    const branches = form.getAll('branch');
    const links: Link[] = [];
    for (const [i, given] of form.getAll('repo').entries()) {
      if (typeof given !== 'string' || !given.trim()) continue;
      const b = branches[i];
      try {
        links.push(resolveLink(given.trim(), typeof b === 'string' && b.trim() ? b.trim() : undefined));
      } catch (e) {
        if (e instanceof LinkError) throw new HttpError(400, e.message);
        throw e;
      }
    }
    const ref = form.get('ref');
    // The Confluence version the page was read at, when it came from an address.
    const read = Number(form.get('version'));
    const role = refKind(typeof ref === 'string' ? ref : '') !== 'page' ? undefined : asIs ? ('design' as const) : kind === 'prd' ? ('prd' as const) : undefined;
    // Followed from the version it was read at, whatever the page is: else the first check takes the page as it is then.
    const seen = refKind(typeof ref === 'string' ? ref : '') === 'page' ? seenOf(read, asIs) : {};
    const refs = typeof ref === 'string' && /^https?:\/\//.test(ref) ? [{ url: ref, kind: refKind(ref), ...(role ? { role } : {}), ...seen }] : [];
    let prep: ReturnType<typeof prepareImport>;
    try {
      prep = prepareImport(input, { home: opts.home, name: opts.name, kind, refs, links, ...(asIs ? { md: asIs.md } : {}) });
    } catch (e) {
      if (e instanceof ImportError) throw new HttpError(IMPORT_STATUS[e.code], e.message);
      throw e;
    }
    // A new import that went through replaces whatever was held.
    heldImport = null;
    if (prep.prd) {
      // No agent stage: the captain picks their part of the PRD first.
      changed();
      return { name: prep.name, source: prep.source, version: prep.version, prd: true };
    }
    if (asIs) {
      // No agent stage: the design is already written.
      changed();
      return { name: prep.name, source: prep.source, version: prep.version };
    }
    // With files still to come (the home page's Import form), nothing starts: `go` does, once they are in.
    // No round is set meanwhile, so POST /api/files takes them.
    if (form.get('hold') === '1') {
      heldImport = prep;
      changed();
      return { name: prep.name, source: prep.source, version: prep.version, held: true };
    }
    return runImportStage(prep, cfg);
  };

  /**
   * The document an import kept whose agent stage has not drawn it: the held import's, else the one the
   * newest `import <file> · text` version names, while the design is still importable and the file is in
   * source/. A held import lost with its tab, or a stage that failed, can be run again from it.
   */
  const importAgainSource = (): string | null => {
    if (!importable(store.read().doc) || existsSync(join(dir, PRD_FILE))) return null;
    if (heldImport) return heldImport.source;
    for (const h of [...store.history()].reverse()) {
      const m = /^import (.+) · text$/.exec(h.note);
      if (!m) continue;
      const source = `source/${m[1]}`;
      return existsSync(join(dir, source)) ? source : null;
    }
    return null;
  };
  /** POST /api/import/again: the agent stage of the import kept, as the round. */
  const importAgain = () => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; go on when it is done`, 'busy');
    if (heldImport) return goImport();
    const source = importAgainSource();
    if (!source) throw new HttpError(409, 'there is no imported document to draw again');
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    return runImportStage({ name: opts.name, dir, source, version: store.read().version }, cfg);
  };

  /** The stage of a prepared import held for its files, until POST /api/import/go. */
  let heldImport: ReturnType<typeof prepareImport> | null = null;
  const goImport = () => {
    notClosed();
    if (round) throw new HttpError(409, `busy: the agent is ${doing()}; go on when it is done`);
    if (!heldImport) throw new HttpError(409, 'no import is held for this design');
    const prep = heldImport;
    if (!importable(store.read().doc) || existsSync(join(dir, PRD_FILE))) throw new HttpError(409, 'the design has changed since the import was held; import again');
    const cfg = config();
    if (cfg.configError) throw new HttpError(400, `specfit.json: ${cfg.configError}`);
    heldImport = null;
    return runImportStage(prep, cfg);
  };

  /** Starts the agent stage of a prepared import as the round; both `startImport` and `goImport` end here. */
  const runImportStage = (prep: ReturnType<typeof prepareImport>, cfg: ReturnType<typeof config>) => {
    installCleanup();
    const r: Round = { kind: 'import', file: prep.source, ids: [], known: new Set(), at: new Date().toISOString(), lines: [], stop: new AbortController() };
    round = r;
    try {
      changed();
    } catch (e) {
      console.error('specfit:', e);
    }
    const fail = { loginHint: cfg.agent.loginHint, agent: cliName(cfg.agent.command), file: prep.source };
    r.done = importStage(prep, {
      config: cfg,
      signal: r.stop.signal,
      onRepo: files => (r.repo = files),
      onStart: work => {
        broadcast('import:start', { file: prep.source, repo: r.repo ?? [], at: r.at });
        watchWorkingCopy(r, work);
      },
      onLine: l => {
        const line = trimLine(l);
        r.lines = [...r.lines, line].slice(-KEEP_LINES);
        broadcast('import:line', { line });
      },
    })
      .then(res => {
        if (res.ok) {
          warnOutside(res.outside);
          endRound(r, 'import:done', { file: res.source, version: res.version, pending: res.pending, blocks: res.blocks, errors: res.errors, outside: res.outside, timing: res.timing });
        } else endRound(r, 'import:error', { reason: res.reason, detail: res.detail, version: res.version, ...fail });
      })
      .catch((e: unknown) => {
        console.error('specfit: the import round failed:', e);
        endRound(r, 'import:error', { reason: 'internal', detail: e instanceof Error ? e.message : String(e), ...fail });
      });
    return { name: prep.name, source: prep.source, version: prep.version, at: r.at };
  };

  /** Picks the agent and its model: writes the design's own specfit.json, only with a model the agent lists. */
  const putConfig = (b: Record<string, unknown>) => {
    const cli = b.cli;
    if (cli !== 'claude' && cli !== 'codex') throw new HttpError(400, 'cli must be claude or codex');
    const model = b.model === undefined || b.model === null || b.model === '' ? null : b.model;
    if (model !== null && typeof model !== 'string') throw new HttpError(400, 'model must be a string');
    const cur = config();
    if (cur.configError) throw new HttpError(400, `specfit.json: ${cur.configError}`);
    const same = cliName(cur.agent.command) === cli;
    const models = (same ? cur : defaultConfig(cli)).agent.models ?? [];
    if (models.length && !models.some(m => m.id === model)) throw new HttpError(400, `model must be one of ${models.map(m => m.id).join(', ')}`);
    if (!models.length && model) throw new HttpError(400, `${cli} lists no models in specfit.json; it runs its own default`);
    const p = join(dir, 'specfit.json');
    const before = existsSync(p) ? readFileSync(p, 'utf8') : null;
    let file: Record<string, unknown> = {};
    if (before !== null) {
      try {
        file = JSON.parse(before) as Record<string, unknown>;
      } catch {
        throw new HttpError(400, `${tildePath(p)} is not valid JSON; fix it by hand first`);
      }
    }
    const agent: Record<string, unknown> = { ...((file.agent as Record<string, unknown> | undefined) ?? {}) };
    /** What this write changed in the design's own file: `agent.x` set, `-agent.x` removed. */
    const changed: string[] = [];
    if (!same) {
      // Another CLI: its own command. The old CLI's settings that this file itself set go; the shared
      // specfit.json's settings are left alone, not shadowed.
      agent.command = defaultConfig(cli).agent.command;
      changed.push('agent.command');
      for (const k of ['model', 'modelFlag', 'models', 'extraArgs', 'loginHint']) {
        if (k in agent) {
          delete agent[k];
          if (k !== 'model' || !model) changed.push(`-agent.${k}`);
        }
      }
    }
    if (model) {
      if (agent.model !== model) changed.push('agent.model');
      agent.model = model;
    } else if ('model' in agent && same) {
      delete agent.model;
      changed.push('-agent.model');
    }
    const write = (a: Record<string, unknown>) => atomicWrite(p, `${JSON.stringify({ ...file, agent: a }, null, 2)}\n`);
    write(agent);
    try {
      // A model inherited from the shared specfit.json must not follow the agent to a CLI with no list.
      if (!model && loadConfig(dir).agent.model) {
        write({ ...agent, model: null });
        changed.push('agent.model');
      }
      loadConfig(dir);
    } catch (e) {
      if (before === null) (recordGone(p), rmSync(p, { force: true }));
      else atomicWrite(p, before);
      throw new HttpError(400, e instanceof Error ? e.message : String(e));
    }
    announceConfig();
    return { ...pageConfig(), changed, file: tildePath(p) };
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

  // ---------------------------------------------------------------- the agents' permission asks

  type Panel = 'chat' | 'discuss';
  interface PermItem {
    id: string;
    panel: Panel;
    type: 'ask' | 'denied';
    tool: string;
    kind: string;
    summary: string;
    detail: string;
    why?: string;
    /** What "for this conversation" would allow, when it may. */
    session?: string;
    /** A refused call whose detail is not the whole call: it is only dismissed. */
    cut?: boolean;
    /** Not a call: `noShell` says the agent has no shell, as there is no sandbox; `noBrowser`, no browser, as no node runs it. */
    notice?: 'noShell' | 'noBrowser';
    answer?: PermissionAnswer;
    at: string;
  }
  let perms: PermItem[] = [];
  /** The asks that wait, by id: answering one lets its call go on, or not. */
  const asking = new Map<string, (a: PermissionAnswer) => void>();
  const MAX_DENIED = 5;
  const announcePerms = () => {
    if (!closed) broadcast('permissions', { items: perms });
  };
  const newPermId = () => `p${randomBytes(6).toString('hex')}`;
  const askPerm = (panel: Panel) => (a: PermissionAsk, signal: AbortSignal): Promise<PermissionAnswer> =>
    new Promise(resolve => {
      if (closed || signal.aborted) return resolve('deny');
      const id = newPermId();
      const onAbort = () => {
        if (!asking.has(id)) return;
        perms = perms.filter(p => p.id !== id);
        asking.get(id)!('deny');
        announcePerms();
      };
      asking.set(id, answer => {
        asking.delete(id);
        signal.removeEventListener('abort', onAbort);
        resolve(answer);
      });
      signal.addEventListener('abort', onAbort, { once: true });
      perms = [...perms, { ...a, id, panel, type: 'ask', at: new Date().toISOString() }];
      announcePerms();
    });
  const deniedPerm = (panel: Panel) => (d: PermissionDenied) => {
    if (closed) return;
    const item: PermItem = { ...d, id: newPermId(), panel, type: 'denied', at: new Date().toISOString() };
    const mine = perms.filter(p => p.panel === panel && p.type === 'denied' && !p.answer);
    const drop = new Set(mine.slice(0, Math.max(0, mine.length + 1 - MAX_DENIED)).map(p => p.id));
    perms = [...perms.filter(p => !drop.has(p.id)), item];
    announcePerms();
  };
  /** A panel's turn ended: what it still asked is denied, and what was answered goes; a refusal not answered stays. */
  const turnOver = (panel: Panel, all = false) => {
    for (const p of perms) if (p.panel === panel && p.type === 'ask' && !p.answer) asking.get(p.id)?.('deny');
    const before = perms.length;
    perms = perms.filter(p => p.panel !== panel || (!all && p.type === 'denied' && !p.answer));
    if (perms.length !== before) announcePerms();
  };
  const resetPerms = (panel: Panel) => turnOver(panel, true);
  /** POST /api/permission. */
  const answerPerm = (b: Record<string, unknown>) => {
    notClosed();
    const { id, answer } = b;
    if (typeof id !== 'string') throw new HttpError(400, 'id must be the id of an ask');
    if (answer !== 'allow' && answer !== 'session' && answer !== 'deny') throw new HttpError(400, 'answer must be allow, session or deny');
    const item = perms.find(p => p.id === id);
    if (!item || item.answer) throw new HttpError(404, `no ask ${id.slice(0, 40)} waits for an answer`);
    if (item.type === 'ask') {
      if (answer === 'session' && !item.session) throw new HttpError(400, 'this call cannot be allowed for the whole conversation');
      item.answer = answer;
      asking.get(id)?.(answer);
    } else {
      if (answer === 'session') throw new HttpError(400, 'a refused call is allowed once, or dismissed');
      if (answer === 'allow' && item.cut) throw new HttpError(400, 'this call was too long to show in full, so it cannot be allowed; only dismissed');
      if (answer === 'allow') {
        const text = allowText(item.detail, sentLang(b.lang) ?? replyLang(dir, undefined, config()));
        if (item.panel === 'chat') sendChat({ text, view: typeof b.view === 'string' && (CHAT_VIEWS as readonly string[]).includes(b.view) ? b.view : 'prose', ...(typeof b.lang === 'string' ? { lang: b.lang } : {}) });
        else discuss.allow(text);
      }
      item.answer = answer;
    }
    announcePerms();
    return { items: perms };
  };

  const discuss = discussController({ dir, store, config, intact, changed, inRound: ids => ids.some(id => !!round?.known.has(id)), announce: s => {
    broadcast('discuss', s);
    announceChat(); // the SDK may be there now
  }, agent: opts.discuss, perms: { ask: askPerm('discuss'), denied: deniedPerm('discuss'), turnOver: () => turnOver('discuss'), reset: () => resetPerms('discuss') } });

  // Both specfit.json files, as last announced: a change to either goes out as `config`.
  const configPaths = [join(dir, 'specfit.json'), sharedConfig];
  const configKey = () =>
    configPaths
      .map(p => {
        try {
          return readFileSync(p, 'utf8');
        } catch {
          return '';
        }
      })
      .join('\0');
  let configAnnounced = configKey();
  function announceConfig(): void {
    const k = configKey();
    if (k === configAnnounced) return;
    configAnnounced = k;
    broadcast('config', pageConfig());
    announceChat();
  }
  let configTimer: ReturnType<typeof setTimeout> | undefined;
  const onConfigEvent = () => {
    clearTimeout(configTimer);
    configTimer = setTimeout(announceConfig, DEBOUNCE_MS);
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
  const watcher = watch(dir, (_, file) => {
    if (file === 'specfit.json' || file === null) onConfigEvent();
    clearTimeout(timer);
    timer = setTimeout(onFileChange, DEBOUNCE_MS);
  });
  watcher.on('error', e => console.error(`specfit: stopped watching ${dir}:`, e));
  // The shared specfit.json sits one level up, beside the other designs.
  let parentWatcher: FSWatcher | undefined;
  try {
    parentWatcher = watch(opts.home, (_, file) => {
      if (file === 'specfit.json' || file === null) onConfigEvent();
    });
    parentWatcher.on('error', e => console.error(`specfit: stopped watching ${sharedConfig}:`, e));
  } catch (e) {
    console.error(`specfit: cannot watch ${sharedConfig}:`, e);
  }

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
    const [js, css] = await Promise.all([uiScript(), uiStyles()]);
    const esc = escHtml;
    const nonce = pageNonce();
    return new Response(
      `<!doctype html>\n<html lang="${esc(config().lang)}"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
        `<title>Specfit · ${esc(opts.name)}</title><style>${css}</style></head>` +
        `<body><div id="app"></div><script type="module" nonce="${nonce}">${js}</script></body></html>\n`,
      pageHeaders(nonce),
    );
  };

  type Handler = (req: Request, m: RegExpExecArray, srv: BunServer<undefined>) => Response | Promise<Response>;
  const routes: [RegExp, Partial<Record<string, Handler>>][] = [
    [/^\/$/, { GET: page }],
    [FONT_PATH, { GET: (_, m) => fontFile(m) }],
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
        const id = segment(m[1]!);
        if (!store.read().doc.comments.some(c => c.id === id)) throw new HttpError(404, `no comment ${id}`);
        notInRound(id, 'edit');
        store.updateComment(id, text);
        return json({ version: changed() });
      },
      DELETE: (_, m) => {
        const id = segment(m[1]!);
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
      const id = segment(m[1]!);
      notDuringRound('edit the text');
      const cur = store.read();
      store.writeMd(editProse(cur.doc, id, text), `edit ${id}`, { expectHash: cur.hash });
      return json({ version: changed() });
    } }],
    [/^\/api\/apply$/, { POST: () => json(startRound(), 202) }],
    [/^\/api\/chat$/, {
      GET: () => {
        const conversation = currentConversation(dir);
        return json({ conversation, lines: conversation ? readChat(dir, conversation) : [], ...chatInfo() });
      },
      POST: async req => json(sendChat(await body(req)), 202),
    }],
    [/^\/api\/chat\/new$/, { POST: () => json(newChat()) }],
    [/^\/api\/chat\/stop$/, { POST: async req => json(stopChat(req.body ? (await body(req)).at : undefined), 202) }],
    [/^\/api\/chat\/queue\/resume$/, { POST: () => json(resumeQueue(), 202) }],
    [/^\/api\/chat\/queue\/([^/]+)$/, { DELETE: (_, m) => json(unqueue(segment(m[1]!))) }],
    [/^\/api\/discuss$/, { GET: () => json(discuss.state()) }],
    [/^\/api\/permission$/, { POST: async req => json(answerPerm(await body(req))) }],
    [/^\/api\/decisions$/, { GET: () => json(decisionRecords(dir)) }],
    [/^\/api\/discuss\/confirm$/, { POST: async req => json(discuss.confirm(await body(req)), 201) }],
    [/^\/api\/discuss\/(start|answers|ask|reopen)$/, { POST: async (req, m) => {
      const b = await body(req);
      discuss.speak(b.lang);
      return json(discuss[m[1] as 'start' | 'answers' | 'ask' | 'reopen'](b), 202);
    } }],
    [/^\/api\/discuss\/(drafts|retry|points|deeper)$/, { POST: async (req, m) => {
      if (req.body) discuss.speak((await body(req)).lang);
      return json(discuss[m[1] as 'drafts' | 'retry' | 'points' | 'deeper'](), 202);
    } }],
    [/^\/api\/discuss\/(install|stop)$/, { POST: (_, m) => json(discuss[m[1] as 'install' | 'stop'](), 202) }],
    [/^\/api\/config$/, { GET: () => json(pageConfig()), PUT: async req => json(putConfig(await body(req))) }],
    [/^\/api\/export\/write$/, { POST: async req => {
      const b = await body(req);
      const kinds = b.kinds === undefined ? [...EXPORT_KINDS] : b.kinds;
      if (!Array.isArray(kinds) || !kinds.every(k => typeof k === 'string' && isExportKind(k))) {
        throw new HttpError(400, `kinds must be a list of ${EXPORT_KINDS.join(', ')}`);
      }
      let paths: string[];
      try {
        paths = writeExports(store, kinds, { lang: config().lang, delta: b.delta === true, comments: b.comments === true });
      } catch (e) {
        if (e instanceof ExportPathError) throw new HttpError(409, e.message);
        throw e;
      }
      return json({ paths: paths.map(p => tildePath(p)), lastHandoff: store.lastHandoff() });
    } }],
    [/^\/api\/export\/([^/]+)$/, { GET: (req, m) => {
      const kind = segment(m[1]!);
      if (!isExportKind(kind)) throw new HttpError(404, `no export ${kind}; there are ${EXPORT_KINDS.join(', ')}`);
      const q = new URL(req.url).searchParams;
      return json(exportText(store, kind, { lang: config().lang, delta: q.get('delta') === '1', comments: q.get('comments') === '1' }));
    } }],
    [/^\/api\/import$/, { POST: async req => json(await startImport(req), 202) }],
    [/^\/api\/import\/go$/, { POST: async () => json({ at: goImport().at }, 202) }],
    [/^\/api\/import\/again$/, { POST: async () => json({ at: importAgain().at }, 202) }],
    [/^\/api\/prd\/regenerate$/, { POST: async req => json(await regenerate(req.body ? await body(req) : {}), 202) }],
    [/^\/api\/prd\/scope$/, { POST: async req => json(pickScope(await body(req)), 202) }],
    [/^\/api\/prd\/propose$/, { POST: async req => json(propose(req.body ? sentLang((await body(req)).lang) : undefined), 202) }],
    [/^\/api\/context$/, { GET: () => json(contextView()) }],
    [/^\/api\/refs\/check$/, { POST: async req => json(checkNow(req.body ? await body(req) : {}), 202) }],
    [/^\/api\/refs\/review$/, { POST: async req => json(startReview(await body(req)), 202) }],
    [/^\/api\/refs\/view$/, { GET: req => json(viewRef(req)) }],
    [/^\/api\/files$/, {
      GET: () => json({ tree: filesTree() }),
      POST: async req => json(await addUploaded(req), 201),
      PATCH: async req => json(await moveUploaded(req)),
      DELETE: async req => json(await removeFile(req)),
    }],
    [/^\/api\/files\/view$/, { GET: req => json(viewFile(req)) }],
    [/^\/api\/files\/raw$/, { GET: req => rawFile(req) }],
    [/^\/api\/refs$/, {
      POST: async req => json(editRefs('POST', await body(req)), 201),
      PATCH: async req => json(editRefs('PATCH', await body(req))),
      DELETE: async req => json(editRefs('DELETE', await body(req))),
    }],
  ];

  const handle = async (req: Request, path: string, srv: BunServer<undefined>): Promise<Response> => {
    for (const [re, methods] of routes) {
      const m = re.exec(path);
      if (!m) continue;
      const h = methods[req.method];
      if (!h) return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405, headers: { allow: Object.keys(methods).join(', '), 'content-type': 'application/json', 'x-content-type-options': 'nosniff' } });
      try {
        return await h(req, m, srv);
      } catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.message, e.code);
        if (e instanceof StaleError) return fail(409, e.message);
        console.error('specfit:', e);
        return fail(500, e instanceof Error ? e.message : String(e));
      }
    }
    return fail(404, 'not found');
  };

  return {
    handle,
    busy: () => round !== null,
    async stop(how = {}) {
      gone = !!how.gone;
      closed = true;
      for (const answer of [...asking.values()]) answer('deny');
      discuss.close();
      proposal.stop?.abort(new Error('Specfit is stopping'));
      checkStop.abort();
      await within(checkDone, STOP_WAIT_MS);
      if (!gone && round) {
        // Before the page's stream closes, so it hears how the round ended: agent killed, working dir removed, lock released.
        round.stop.abort(new Error('Specfit is stopping'));
        await within(round.done ?? Promise.resolve(), STOP_WAIT_MS);
      }
      watcher.close();
      parentWatcher?.close();
      clearTimeout(timer);
      clearTimeout(configTimer);
      clearInterval(round?.poll);
      for (const c of clients) {
        try {
          c.close();
        } catch {
          // already closed
        }
      }
      clients.clear();
      if (gone && round) {
        round.stop.abort(new DesignGoneError());
        await round.done;
      }
      sessions.close();
    },
  };
}
