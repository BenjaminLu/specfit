// What the page knows: the server's view of the design (`S.data`), the page's own
// state (`UI`), the render context the view renderers read (`RC`), and the label
// registry the renderers fill (`REG`). Modules call each other through `hooks`, which
// main.ts fills, so no module imports main.

import { openPoints } from '../src/points.ts';
import type { ChatLine } from '../src/chat.ts';
import type { Issue } from '../src/check.ts';
import type { DiscussState } from '../src/discuss/controller.ts';
import type { Comment, DesignDoc } from '../src/model.ts';
import type { ErLayout } from '../src/design-app.ts';
import type { ChangeGroup } from '../src/export/changes.ts';
import type { VersionEntry } from '../src/store.ts';
import { T, Tf } from './i18n.ts';
import { esc } from './util.ts';

export type Mark = 'new' | 'mod' | 'del';

/** GET api/doc and GET api/version/:v. */
export interface DocView {
  name: string;
  /** Where its design.md is: from `~` under the home folder, else absolute. */
  path: string;
  /** The server was started with --here. */
  here: boolean;
  doc: DesignDoc;
  issues: Issue[];
  version: number;
  diff: Record<string, Mark>;
  /** An apply version's changes, grouped by the comment they answer. */
  changes: ChangeGroup[] | null;
  history: VersionEntry[];
  config: {
    /** The language of the agent's replies and exports. */
    lang: string;
    /** The lang a specfit.json writes, which the page follows before the browser's language; null when none does. */
    pageLang: string | null;
    configError?: string;
    /** The CLI the command runs (claude, codex, or another), and its name on the page. */
    cli: string;
    agentName: string;
    unrestricted: boolean;
    /** The specfit.json every design shares, written like `path`. */
    sharedFile: string;
    agent: { loginHint: string; command: string[]; model?: string; models?: { id: string; label: string; note: string }[] };
    /** The agents the model menu offers, with their models. */
    agents: { cli: string; name: string; models: { id: string; label: string; note: string }[] }[];
  };
  related: Record<string, string[]>;
  layout: ErLayout;
  /** The apply round in progress. */
  apply: Round | null;
  /** The chat message in progress. */
  chat: ChatRound | null;
  /** What the Chat and Discuss agents wait for the person to allow, and calls auto mode refused. */
  permissions?: PermItem[];
  /** An import's agent stage in progress. */
  import: ImportRound | null;
  /** The references: pages (a PRD among them) and Figma files, and the repos and branches it is read against, by folder name: never a full path. */
  refs: {
    pages: {
      url: string;
      /** A Confluence page, a Figma file, a GitHub issue or pull request (read with gh), or any other link. */
      kind: 'page' | 'figma' | 'issue' | 'link';
      role?: 'prd' | 'design';
      follow: boolean;
      seen?: { version: number; source: string; design?: number; name?: string };
      latest?: number;
      /** An issue's last snapshot: its title, state (OPEN, CLOSED, MERGED), comment count, and when it was taken. */
      issue?: { title: string; state: string; comments: number; at: string };
    }[];
    repos: { folder: string; branch: string }[];
    /** A check of the followed pages is running; `results` is what it (or the last one) found so far. */
    checking: boolean;
    /** How many pages the running check covers, and how many of them it has done. */
    total: number;
    done: number;
    results: { url: string; state: 'baseline' | 'same' | 'updated' | 'failed'; version?: number; error?: string }[];
  };
  /** The review of a reference's change in progress. */
  review: { url: string; at: string; lines: string[] } | null;
  /** A design written from a PRD: where it stands. Null for any other design. */
  prd: PrdView | null;
  /** Nothing structured in the design yet (no block, no comment): the page offers to import a document. */
  importable: boolean;
  /** The document an import kept (`source/<file>`) whose agent stage has not drawn it: the panel offers to run it again. */
  importAgain: string | null;
}

export interface PrdView {
  /** The PRD as Markdown while there is no design yet. */
  text: string | null;
  stage: 'scope' | 'generating' | 'designed';
  pieces: { id: string; title: string; summary: string }[] | null;
  scope: { picked: string[]; note: string } | null;
  generated: number | null;
  proposing: boolean;
  error: { reason: string; detail: string } | null;
  /** PRD references added since the design was written. */
  added: string[];
  /** The PRD references differ from those the design was written from. */
  changed: boolean;
}

/** An import's agent stage: the document (as kept in source/), when it started, the agent's output so far. */
export interface ImportRound {
  file: string;
  /** The reference whose change is reviewed: a review round takes the import's place on the page. */
  review?: string;
  /** The repo files the agent got, as `repo/<path>` (read-only copies). */
  repo?: string[];
  at: string;
  lines: string[];
}

/** A chat message the agent is working on: the message, when it started, the comments there then, the agent's output so far. */
export interface ChatRound {
  text: string;
  target?: string;
  view: string;
  conversation: string;
  at: string;
  known: string[];
  lines: string[];
}

/** How chat runs and what waits for its turn: in every answer of api/chat, and the `chat:queue` event. */
export interface ChatInfo {
  /** `session`: one that stays open; `round`: a new agent for each message. */
  mode: 'session' | 'round';
  /** Claude Code without the Agent SDK: installing it makes chat a session. */
  canInstall: boolean;
  /** The install there is from an earlier Specfit, without the browser: it is offered again, and says why. */
  old?: boolean;
  /** `held`: the queue waits for the person. `cleared`: how many messages the last New chat dropped. */
  queue: { items: { id: string; text: string; target?: string; view: string; at: string }[]; held: boolean; cleared: number };
}

/** An apply round: its comments, when it started, the agent's output so far. */
export interface Round {
  ids: string[];
  /** Every comment there when the round started; none of them can change until it ends. */
  known: string[];
  at: string;
  lines: string[];
}

/** `apply:preview`: the agent's working copy, drawn while it works. */
export type LivePreview = Pick<DocView, 'doc' | 'issues' | 'diff' | 'related'>;

export type ViewId = 'prose' | 'flow' | 'seq' | 'er' | 'api' | 'redis';

export const VIEWS: { id: ViewId; kind: string; hash: string; key: string; short?: string }[] = [
  { id: 'prose', kind: 'prose', hash: 'prose', key: '1' },
  { id: 'flow', kind: 'flow', hash: 'flow', key: '2' },
  { id: 'seq', kind: 'sequence', hash: 'sequence', key: '3', short: 'Seq' },
  { id: 'er', kind: 'erd', hash: 'er', key: '4' },
  { id: 'api', kind: 'openapi', hash: 'api', key: '5' },
  { id: 'redis', kind: 'redis', hash: 'redis', key: '6' },
];

export const viewName = (v: ViewId): string =>
  ({ prose: T('Prose', '原文'), flow: T('Flow', '流程'), seq: 'Sequence', er: 'ER', api: 'API', redis: 'Redis' })[v];

/** The view that shows a target (`sequence:booking#m4` → seq). */
export function viewOf(target: string): ViewId {
  const kind = target.slice(0, target.indexOf(':'));
  return VIEWS.find(v => v.kind === kind)?.id ?? 'prose';
}

/** The views that zoom as a picture; Redis scales its diagram inside a box of its own (no `.dia` pane). */
export const DIAGRAM: Partial<Record<ViewId, true>> = { flow: true, seq: true, er: true, redis: true };

/** A call of the Chat or Discuss agent that waits for the person, or that auto mode refused (src/design-app.ts). */
export interface PermItem {
  id: string;
  panel: 'chat' | 'discuss';
  type: 'ask' | 'denied';
  tool: string;
  kind: string;
  summary: string;
  detail: string;
  why?: string;
  session?: string;
  /** A refused call too long to show in full: it cannot be allowed, only dismissed. */
  cut?: boolean;
  /** Not a call: `noShell` says the agent has no shell, as this computer has no sandbox for it; `noBrowser`, that it has no browser, as no node runs it. */
  notice?: 'noShell' | 'noBrowser';
  answer?: 'allow' | 'session' | 'deny';
  at: string;
}

export const S: {
  data: DocView | null;
  /** An old version the captain opened read-only. */
  preview: (DocView & { note: string; at: string }) | null;
  /** The agent's working copy during a round (S.data with its doc swapped), until the round ends. */
  live: DocView | null;
  round: Round | null;
  /** The chat message in progress (it holds the one round, as an apply round does). */
  chat: ChatRound | null;
  /** An import's agent stage in progress (the one round too). */
  imp: ImportRound | null;
  /** The current conversation (GET api/chat). */
  log: { conversation: string | null; lines: ChatLine[] };
  info: ChatInfo;
  /** The discussion (GET api/discuss), once read. */
  disc: DiscussState | null;
  /** The agents' permission asks and refusals (api/doc, then the `permissions` event). */
  perms: PermItem[];
} = { perms: [], data: null, preview: null, live: null, round: null, chat: null, imp: null, log: { conversation: null, lines: [] }, info: { mode: 'round', canInstall: false, queue: { items: [], held: false, cleared: 0 } }, disc: null };

type PageRefView = DocView['refs']['pages'][number];

/** A followed page with a version newer than the one the design took in. */
export const updated = (p: PageRefView): boolean => p.kind === 'page' && p.follow && !!p.seen && p.latest !== undefined && p.latest > p.seen.version;

/** A GitHub reference is a pull request when its address says so. */
export const isPull = (url: string) => /^https:\/\/(?:www\.)?github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(url);

/** The state of an issue as GitHub writes it: Open, Closed, Merged. */
export const issueState = (s: string) => ({ OPEN: 'Open', CLOSED: 'Closed', MERGED: 'Merged' })[s] ?? s;

/** An issue whose last check wrote a new snapshot: its content changed. */
export const issueChanged = (p: PageRefView): boolean => p.kind === 'issue' && p.follow && !!S.data?.refs.results.some(r => r.url === p.url && r.state === 'updated');

/** Where a reference lives, as the tree and References group it: Confluence per site, GitHub, Figma, other links per host. */
export function refGroup(p: PageRefView): { key: string; name: string; host: string; reads: 'round' | 'write' | 'no' } {
  let host = '';
  try {
    host = new URL(p.url).host.replace(/^www\./, '');
  } catch {
    // grouped with no host
  }
  // A page not on Confluence (a PRD kept as a link) is a link to the eye too.
  if (p.kind === 'page' && /\.atlassian\.net$/.test(host)) return { key: `page:${host}`, name: 'Confluence', host, reads: pageReads(p) };
  if (p.kind === 'issue') return { key: 'issue', name: 'GitHub', host: 'github.com', reads: 'round' };
  if (p.kind === 'figma') return { key: 'figma', name: 'Figma', host: 'figma.com', reads: 'no' };
  return { key: `link:${host}`, name: T('Other links', '其他連結'), host, reads: p.kind === 'page' ? pageReads(p) : 'no' };
}

/** A page on Confluence can be checked and followed; a page elsewhere (a PRD kept as a link) cannot. */
export const onConfluence = (p: PageRefView): boolean => {
  try {
    return /\.atlassian\.net$/.test(new URL(p.url).hostname);
  } catch {
    return false;
  }
};

/** A page is read when the design is written only as its PRD or as a Design beside it; any other page goes by its address. */
export const pageReads = (p: PageRefView): 'write' | 'no' => (p.role === 'prd' || p.role === 'design' ? 'write' : 'no');

/** The references in their groups, in the order Confluence, GitHub, Figma, other links. */
export function groupedRefs(ps: PageRefView[]): { key: string; name: string; host: string; reads: 'round' | 'write' | 'no'; refs: PageRefView[] }[] {
  const order = { page: 0, issue: 1, figma: 2, link: 3 } as const;
  const out = new Map<string, { key: string; name: string; host: string; reads: 'round' | 'write' | 'no'; refs: PageRefView[] }>();
  for (const p of [...ps].sort((a, b) => order[a.kind] - order[b.kind])) {
    const g = refGroup(p);
    const at = out.get(g.key) ?? { ...g, refs: [] };
    // A group says the most any of its references is read.
    if (g.reads === 'write' && at.reads === 'no') at.reads = 'write';
    at.refs.push(p);
    out.set(g.key, at);
  }
  return [...out.values()];
}

/** How long ago `iso` was, in a few words. */
export function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return iso;
  if (s < 60) return T('just now', '剛剛');
  if (s < 3600) return Tf('{n} min ago', '{n} 分鐘前', { n: Math.floor(s / 60) });
  if (s < 86400) return Tf('{n} h ago', '{n} 小時前', { n: Math.floor(s / 3600) });
  return Tf('{n} days ago', '{n} 天前', { n: Math.floor(s / 86400) });
}

/** A page's name from its address: the last part of the path (Confluence puts the title there). */
export function pageName(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? url;
    return decodeURIComponent(last.replace(/\+/g, ' '));
  } catch {
    return url;
  }
}

/** Round events seen on the stream, so a late POST answer cannot restart a round that already ended. */
export const counters = { events: 0 };

/** Whether the captain can edit or delete comment `id` now: not while a round holds it. */
export const editable = (c: Comment) => c.status === 'open' && !S.round?.known.includes(c.id) && !S.chat?.known.includes(c.id);

/** A comment as the page shows it: during a round, its comments are applying and the other open ones wait for the next. */
export function statusOf(c: Comment): Comment['status'] | 'queued' {
  if (!S.round || c.status !== 'open') return c.status;
  return S.round.ids.includes(c.id) ? 'applying' : 'queued';
}

/** What the design leaves open, for the person to decide in Discuss (src/points.ts). */
export const points = () => (S.data ? openPoints(S.data.doc) : []);

/** The comments that say what to change and are not applied yet; the open points are not among them. */
export function liveComments(): Comment[] {
  const waiting = new Set(points().map(p => p.id));
  return S.data?.doc.comments.filter(c => c.status !== 'applied' && !waiting.has(c.id)) ?? [];
}

export const UI = {
  view: 'seq' as ViewId,
  /** The tree node shown read-only in the middle (`ref:<url>`, `file:<path>`); null: design.md, as Document shows it. */
  node: null as string | null,
  /** What a document imported into an empty design is: a PRD (the default, as on the home page) or a design spec. */
  importKind: 'prd' as 'prd' | 'design',
  /** An import is being sent (a page given by its address may take 40 s to read): the panel's controls are off. */
  importSending: false,
  side: 'chat' as 'discuss' | 'chat' | 'comments' | 'changes',
  modelOpen: false,
  sel: null as string | null,
  /** What the discussion points at. */
  lit: [] as string[],
  commenting: false,
  pinned: null as string | null,
  hoverEid: null as string | null,
  relKey: null as string | null,
  collapsed: new Set<string>(),
  focusComment: null as string | null,
  fresh: null as string | null,
  /** Null or absent: a diagram fits the width, Document and API are at 100%. */
  zoom: {} as Partial<Record<ViewId, number | null>>,
  fit: {} as Partial<Record<ViewId, number>>,
  narrow: false,
  /** The middle has the whole window. */
  max: false,
  verOpen: false,
  verFlip: false,
  coachOff: false,
  /** Version whose green / amber marks the captain cleared. */
  marksCleared: 0,
  /** Version whose changes animate in, once per view. */
  animVersion: 0,
  animSeen: {} as Partial<Record<ViewId, number>>,
  editingProse: null as string | null,
  exportSel: 'handoff',
};

export interface RC {
  data: DocView;
  diff: Record<string, Mark>;
  issues: Map<string, Issue[]>;
  issueList: Issue[];
  animIdx: number;
  version: number;
  narrow: boolean;
  preview: boolean;
  /** Elements derived from existing code (`from:`), shaded grey (spec §5.7). */
  fromCode: Set<string>;
}

/** Every element a block marks as derived from existing code, as targets. Over JSON, a block's fromCode is a list. */
export function fromCodeOf(doc: DesignDoc): Set<string> {
  const out = new Set<string>();
  for (const n of doc.nodes) {
    if (!('kind' in n) || !n.fromCode) continue;
    for (const el of n.fromCode as Iterable<string>) out.add(`${n.kind}:${n.id}#${el}`);
  }
  return out;
}

/** target → the view that drew it and a short label; refilled on every render. */
export const REG = new Map<string, { view: ViewId; label: string }>();

export function reg(target: string, view: ViewId, label: string): void {
  REG.set(target, { view, label });
  SEEN.set(target, { view, label });
}

/** Labels from earlier renders, so a removed element is still named in the changes list. */
export const SEEN = new Map<string, { view: ViewId; label: string }>();

export const fullLabel = (t: string) => {
  const r = REG.get(t) ?? SEEN.get(t);
  return r ? `${viewName(r.view)} · ${r.label}` : t;
};

/** A version's note in words: the store writes `initial`, `manual edit` and `apply c1,c2`. */
export function noteText(note: string): string {
  if (note === 'initial') return T('First version', '第一版');
  if (note === 'manual edit') return T('Edited by hand', '手動編輯');
  const m = /^apply (c\d+(?:,c\d+)*)$/.exec(note);
  if (m) {
    const n = m[1]!.split(',').length;
    return T(`Applied ${n} comment${n > 1 ? 's' : ''}`, `套用 ${n} 則評論`);
  }
  if (/^settle c/.test(note)) return T('Open points settled', '未決定的事已談定');
  const imp = /^import (.+?)( · text)?$/.exec(note);
  if (imp) return imp[2] ? Tf('Imported {f}: the text', '匯入 {f}：原文', { f: imp[1]! }) : Tf('Imported {f}: diagrams and questions', '匯入 {f}：圖與待確認', { f: imp[1]! });
  const chat = /^chat: ([\s\S]*)$/.exec(note);
  if (chat) return `${T('Chat: ', '對話：')}${chat[1]}`;
  return note;
}

export function stateOf(rc: RC, t: string): 'bad' | Mark | '' {
  return rc.issues.has(t) ? 'bad' : (rc.diff[t] ?? '');
}

/** class / data-eid attributes for an element, with its diff and issue state. */
export function attrs(rc: RC, t: string, extra = ''): string {
  const s = rc.diff[t];
  let c = `el ${extra}`;
  if (rc.fromCode.has(t)) c += ' from-code';
  if (s && s !== 'del') c += ` st-${s}`;
  if (rc.issues.has(t)) c += ' st-bad';
  const st = s && s !== 'del' ? ` style="--i:${Math.min(rc.animIdx++, 9)}"` : '';
  return `class="${c}" data-eid="${esc(t)}"${st}`;
}

/** What the views draw: a previewed old version, else the agent's working copy during a round, else the current design. */
export const shown = (): DocView | null => S.preview ?? S.live ?? S.data;

export const hooks = {
  renderAll: () => {},
  renderTop: () => {},
  renderCoach: () => {},
  renderSide: () => {},
  renderOverlay: () => {},
  jumpTo: (_t: string) => {},
  switchView: (_v: ViewId) => {},
  reload: async () => {},
  setSide: (_t: typeof UI.side) => {},
  clearRel: () => {},
  renderPill: () => {},
  markSel: () => {},
  renderLit: () => {},
  beginChat: (_r: ChatRound) => {},
  /** Sends `text` to the agent in Chat, about `targets`. */
  askAgent: (_targets: string[], _text: string) => {},
  setMax: (_on: boolean) => {},
};

/** JSON call to this design's server: `path` is relative (`api/doc`) to the page's address, /d/<name>/. Throws the server's error text. */
/** A refused request: the server's English reason as the message, its status, and its code when it gave one. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const text = await r.text();
  const j = text ? (JSON.parse(text) as T & { error?: string; code?: string }) : ({} as T & { error?: string; code?: string });
  if (!r.ok) throw new ApiError(j.error ?? `${r.status}`, r.status, j.code);
  return j;
}

/** What to say for a refusal: `busy` in the page's language when the server said busy, else the server's reason. */
export const whyRefused = (e: unknown, busy: string) => ((e as { code?: string }).code === 'busy' ? busy : e instanceof Error ? e.message : String(e));

/**
 * The event stream a hidden page gives back (main.ts) is kept while `held` requests are out that start a
 * round once they are answered (a regenerate or an import reading Confluence pages first): the round's
 * start and end come only through the stream. `sync` is main.ts's, run when one is answered.
 */
export const stream = { held: 0, sync: () => {} };

/** Runs `send` with the event stream kept. */
export async function holdingStream<R>(send: () => Promise<R>): Promise<R> {
  stream.held++;
  try {
    return await send();
  } finally {
    stream.held--;
    stream.sync();
  }
}
