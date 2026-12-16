// Chat with the agent beside the diagrams (spec §5.6). The captain's message goes to
// the agent with the element they selected, the view they are looking at, the last 6
// turns of the conversation, the current design.md and Specfit's flagged issues. The
// round is src/agent.ts's working-copy round (editRound): the same sandbox, contract,
// stale rule and one-round lock as applying comments. A working copy that comes back
// unchanged is an answer and makes no version; an edit is committed as one version.
//
// The conversation is a log, one JSON object per line, in
// `design/<name>/.chat/<conversation>.jsonl`: every message and reply, and every
// apply round too (the conversation is the record of what was done). It stays on this
// machine: nothing reads it but the page and the next prompt; never design.md, an
// export or a handoff. 新對話 starts a new file; the newest file is the current one.

import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cliName, collateralOf, DELETE_INTENT, editRound, roundRunning, skillText, type AgentConfig, type ApplyResult, type FailReason, type Lang, type RoundOpts, type Snapshot } from './agent.ts';
import { checkDoc } from './check.ts';
import { diffDocs } from './diff.ts';
import { targetsOf } from './ids.ts';
import type { DesignDoc } from './model.ts';
import { atomicWrite, type DesignStore } from './store.ts';

export const CHAT_DIR = '.chat';
/** The page's views, as its URL hash names them. */
export const CHAT_VIEWS = ['prose', 'flow', 'sequence', 'er', 'api'] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];
const VIEW_NAME: Record<ChatView, string> = { prose: 'Prose (the text of the doc)', flow: 'Flow', sequence: 'Sequence', er: 'ER', api: 'API' };

/** How many earlier turns (a message and its reply) go into each prompt. */
export const TURNS = 6;
const MAX_PROMPT_BYTES = 200 * 1024;
const MAX_TURN_CHARS = 2000;
const MAX_STEPS = 40;
const MAX_STEP = 400;

export interface ChatChange {
  target: string;
  kind: 'new' | 'mod' | 'del';
  /** Changed to keep the views consistent, outside what the message pointed at. */
  collateral: boolean;
}

/** One line of the log. */
export interface ChatLine {
  role: 'user' | 'agent';
  /** An apply round (⇧A): its comments (user) and its result (agent). */
  kind?: 'apply';
  text: string;
  /** The element the captain selected. */
  target?: string;
  view?: string;
  /** The version the round made; null or absent when it made none. */
  version?: number | null;
  /** The model the round ran with (absent: the CLI's own default), and the CLI. */
  model?: string;
  agent?: string;
  /** The agent's progress lines. */
  steps?: string[];
  changes?: ChatChange[];
  /** Targets in the reply that resolve in the design. */
  links?: string[];
  /** Apply: the round's comments (user line), the ones it resolved (agent line), how many came back as questions. */
  ids?: string[];
  asked?: number;
  /** Why the round failed; design.md is then unchanged. */
  error?: { reason: string; detail: string };
  at: string;
}

export type ChatResult =
  | {
      ok: true;
      reply: string;
      version: number | null;
      diff: Map<string, 'new' | 'mod' | 'del'>;
      collateral: string[];
      links: string[];
      line: ChatLine;
      timing: ApplyResult['timing'];
    }
  | { ok: false; reason: FailReason | 'busy'; detail: string; line?: ChatLine; timing?: ApplyResult['timing'] };

export const isConversation = (id: string) => /^[\w-]{1,80}$/.test(id);
const chatFile = (dir: string, conversation: string) => {
  if (!isConversation(conversation)) throw new Error(`not a conversation id: ${conversation}`);
  return join(dir, CHAT_DIR, `${conversation}.jsonl`);
};

/** The newest conversation, or null when there is none yet. */
export function currentConversation(dir: string): string | null {
  const d = join(dir, CHAT_DIR);
  if (!existsSync(d)) return null;
  const ids = readdirSync(d)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => f.slice(0, -'.jsonl'.length))
    .filter(isConversation)
    .sort();
  return ids.at(-1) ?? null;
}

/** Starts a new, empty conversation and returns its id; it is the current one from now on. Ids sort by the time they were made. */
export function newConversation(dir: string, now = new Date()): string {
  mkdirSync(join(dir, CHAT_DIR), { recursive: true });
  const base = now.toISOString().replace(/[:.]/g, '-');
  const cur = currentConversation(dir);
  let id = cur && cur >= base ? `${cur}-1` : base;
  for (let n = 2; existsSync(chatFile(dir, id)); n++) id = `${base}-${n}`;
  atomicWrite(chatFile(dir, id), '');
  return id;
}

/** The current conversation, started when there is none. */
export const ensureConversation = (dir: string) => currentConversation(dir) ?? newConversation(dir);

/** Every readable line of a conversation; a line that is not a log entry is skipped. */
export function readChat(dir: string, conversation: string): ChatLine[] {
  const f = chatFile(dir, conversation);
  if (!existsSync(f)) return [];
  const out: ChatLine[] = [];
  for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const j = JSON.parse(l) as ChatLine;
      if ((j.role === 'user' || j.role === 'agent') && typeof j.text === 'string' && typeof j.at === 'string') out.push(j);
    } catch {
      // a torn or hand-edited line: skip it
    }
  }
  return out;
}

/**
 * Appends one line. The file is rewritten through atomicWrite, which records the
 * write as Specfit's, so a round running meanwhile does not take it for the agent's.
 */
export function appendChat(dir: string, conversation: string, line: ChatLine): void {
  mkdirSync(join(dir, CHAT_DIR), { recursive: true });
  const f = chatFile(dir, conversation);
  const before = existsSync(f) ? readFileSync(f, 'utf8') : '';
  atomicWrite(f, `${before}${before && !before.endsWith('\n') ? '\n' : ''}${JSON.stringify(line)}\n`);
}

/** The log as turns: a captain's line and the replies after it. */
function turnsOf(lines: ChatLine[]): ChatLine[][] {
  const turns: ChatLine[][] = [];
  for (const l of lines) {
    if (l.role === 'user' || !turns.length) turns.push([l]);
    else turns.at(-1)!.push(l);
  }
  return turns;
}

const clip = (s: string, n = MAX_TURN_CHARS) => (s.length > n ? `${s.slice(0, n)}…` : s);

function turnText(turn: ChatLine[]): string {
  return turn
    .map(l => {
      if (l.role === 'user') {
        if (l.kind === 'apply') return `Captain: applied comments ${(l.ids ?? []).join(', ') || '(none)'} through the comments, not the chat`;
        const ctx = [l.view ? `view ${l.view}` : '', l.target ? `selected ${l.target}` : ''].filter(Boolean).join(', ');
        return `Captain${ctx ? ` (${ctx})` : ''}: ${clip(l.text)}`;
      }
      if (l.error) return `Agent: (the round failed, ${l.error.reason}; design.md was left unchanged)`;
      const made = l.version ? `\n(That made version v${l.version}${l.changes?.length ? `, changing ${l.changes.slice(0, 12).map(c => c.target).join(', ')}` : ''}.)` : '';
      if (l.kind === 'apply') return `Agent: applied ${(l.ids ?? []).join(', ') || 'nothing'}${l.asked ? `, asked ${l.asked} question(s)` : ''}.${made}`;
      return `Agent: ${clip(l.text)}${made}`;
    })
    .join('\n');
}

const LANG_NAME: Record<Lang, string> = { 'zh-TW': 'Traditional Chinese (zh-TW)', 'zh-CN': 'Simplified Chinese (zh-CN)', en: 'English' };

export interface ChatMessage {
  text: string;
  target?: string;
  view: string;
  conversation: string;
}

function chatPrompt(msg: ChatMessage, turns: ChatLine[][], start: Snapshot, lang: Lang, withDesign: boolean): string {
  const label = msg.target ? targetsOf(start.doc).get(msg.target)?.label : undefined;
  const view = VIEW_NAME[msg.view as ChatView] ?? msg.view;
  const flagged = checkDoc(start.doc)
    .filter(i => !i.placeholderFor)
    .map(i => `- ${i.target}: ${i.message.en}`);
  return [
    'File to edit: design.working.md',
    '',
    ...(turns.length ? ['Earlier in this conversation, oldest first:', '', ...turns.map(turnText), ''] : []),
    `The captain is looking at the ${view} view${msg.target ? `, with ${msg.target}${label ? ` ("${label}")` : ''} selected` : ', with no element selected'}. Their message:`,
    '',
    msg.text,
    '',
    ...(flagged.length
      ? [
          'Specfit flags these elements as inconsistent between views. When you edit, fix the ones on the path of your change (the same flow, sequence or API call it changes); leave the rest. When you only answer, you may mention them:',
          ...flagged,
          '',
        ]
      : []),
    `Write your reply in ${LANG_NAME[lang]}.`,
    ...(withDesign ? ['', `design.working.md reads, as of version v${start.version}:`, '<design.md>', start.md.replace(/\n$/, ''), '</design.md>'] : ['', 'The design is too long to quote here: read design.working.md.']),
  ].join('\n');
}

/** The target strings in `reply` that resolve in `doc`, in the order they first appear. */
export function linksIn(reply: string, doc: DesignDoc): string[] {
  const known = targetsOf(doc);
  const out = new Set<string>();
  for (const m of reply.matchAll(/(?<![\w-])(?:prose|flow|sequence|erd|openapi|scenario):[\w-]+#[\w.@:>-]+/g)) {
    let t = m[0];
    while (!known.has(t) && /[.:@>-]$/.test(t)) t = t.slice(0, -1);
    if (known.has(t)) out.add(t);
  }
  return [...out];
}

/** The reply without its `collateral:` lines. */
const replyText = (s: string) =>
  s
    .split('\n')
    .filter(l => !/^\s*(?:[-*]\s*)?`?collateral:/i.test(l))
    .join('\n')
    .trim();

const blockOf = (t: string) => (t.includes('#') ? t.slice(0, t.indexOf('#')) : t);
const steps = (lines: string[]) => lines.slice(-MAX_STEPS).map(l => (l.length > MAX_STEP ? `${l.slice(0, MAX_STEP)}…` : l));
const modelOf = (config: AgentConfig) => ({ ...(config.agent.model ? { model: config.agent.model } : {}), agent: cliName(config.agent.command) });

/**
 * One chat round (see the file comment). Busy when a round already runs in this
 * design; otherwise the message and the reply (or why the round failed) go into the
 * conversation's log.
 */
export async function chatRound(store: DesignStore, config: AgentConfig, msg: ChatMessage, opts: RoundOpts & { onStart?(workPath: string): void } = {}): Promise<ChatResult> {
  if (roundRunning(store.dir)) return { ok: false, reason: 'busy', detail: 'the agent is already working; send this when it is done' };
  const history = turnsOf(readChat(store.dir, msg.conversation)).slice(-TURNS);
  const user: ChatLine = { role: 'user', text: msg.text, ...(msg.target ? { target: msg.target } : {}), view: msg.view, at: new Date().toISOString() };
  const skillBytes = Buffer.byteLength(skillText('design-chat'));
  const r = await editRound(store, config, {
    ...opts,
    note: `chat: ${clip(msg.text.replace(/\s+/g, ' '), 40)}`,
    deletable: msg.target && DELETE_INTENT.test(msg.text) ? [msg.target] : [],
    prompt: start => {
      appendChat(store.dir, msg.conversation, user);
      // Older turns go first, then the quoted design, to stay under the cap.
      for (const withDesign of [true, false]) {
        for (let k = history.length; k >= 0; k--) {
          const p = chatPrompt(msg, history.slice(history.length - k), start, config.lang, withDesign);
          if (skillBytes + Buffer.byteLength(p) <= MAX_PROMPT_BYTES) return p;
        }
      }
      return { tooLong: `the message is too long for one prompt (${MAX_PROMPT_BYTES / 1024} KB)` };
    },
  });
  const at = new Date().toISOString();
  if (!r.ok) {
    const line: ChatLine = { role: 'agent', text: '', error: { reason: r.reason, detail: r.detail }, ...modelOf(config), at };
    appendChat(store.dir, msg.conversation, line);
    return { ...r, line };
  }
  const run = r.run!;
  const raw = run.reply ?? run.lines.join('\n');
  const reply = replyText(raw);
  const collateral = collateralOf([...run.lines, ...raw.split('\n')]);
  const diff = r.final ? diffDocs(r.start.doc, r.final) : new Map<string, 'new' | 'mod' | 'del'>();
  const near = (t: string) => !!msg.target && (blockOf(t) === blockOf(msg.target) || t.startsWith(msg.target));
  const changes: ChatChange[] = [...diff].map(([target, kind]) => ({ target, kind, collateral: collateral.includes(target) || (!!msg.target && !near(target)) }));
  const links = linksIn(reply, r.final ?? r.start.doc);
  const line: ChatLine = {
    role: 'agent',
    text: reply,
    version: r.version,
    ...(changes.length ? { changes } : {}),
    ...(links.length ? { links } : {}),
    steps: steps(run.lines),
    ...modelOf(config),
    at,
  };
  appendChat(store.dir, msg.conversation, line);
  return { ok: true, reply, version: r.version, diff, collateral, links, line, timing: r.timing };
}

/** The log line of an apply round's start: its comments. */
export function applyStartLine(ids: string[]): ChatLine {
  return { role: 'user', kind: 'apply', text: `apply ${ids.join(',')}`, ids, at: new Date().toISOString() };
}

/** The log line of an apply round's end: what it applied and changed, or why it failed. */
export function applyEndLine(res: ApplyResult, config: AgentConfig, lines: string[]): ChatLine {
  const at = new Date().toISOString();
  if (!res.ok) return { role: 'agent', kind: 'apply', text: '', error: { reason: res.reason, detail: res.detail }, steps: steps(lines), ...modelOf(config), at };
  const changes: ChatChange[] = [...res.diff].map(([target, kind]) => ({ target, kind, collateral: res.collateral.includes(target) }));
  return {
    role: 'agent',
    kind: 'apply',
    text: '',
    version: res.version,
    ids: res.resolved,
    asked: res.questions.length,
    ...(changes.length ? { changes } : {}),
    steps: steps(lines),
    ...modelOf(config),
    at,
  };
}
