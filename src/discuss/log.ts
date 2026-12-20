// The discussion log (design §4.4). A discussion is one JSON event per line in
// `<design>/.discuss/<id>.jsonl`; its state is the fold of those lines, so it survives a
// restart. It stays on this machine and never touches design.md.
//
// The file can be edited or damaged, and its lines reach the page and the agent: every
// line is checked in full when read, and a line that does not fit is dropped. The same
// check decides what `append` may write, so what is on disk always folds the same way
// it did when it was written.

import { capText, cut, MAX_OWN_CHARS } from '../text-cap.ts';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '../store.ts';

export const DISCUSS_DIR = '.discuss';

/** `targets`: what that choice would touch in the spec; may be empty. */
/** `consequence`: what the choice gives; `cost`: what it costs. In an older log the first says both. */
export interface Option { key: string; label: string; consequence: string; cost?: string; targets: string[] }
export interface Question { id: string; title: string; question: string; why: string; targets: string[]; options: Option[]; dependsOn: string[] }
export type Answer = { pick: string } | { own: string } | { skip: true };
/**
 * `settled`: the person confirmed that the design needs no change for it. `advised`: talking it over changed which option the agent recommends.
 * `planned`: it is in the list of what the agent would settle by itself, to accept as a whole.
 */
export interface Decision { question: Question; answer: Answer | null; status: 'open' | 'decided' | 'skipped'; version: number; commentId?: string; settled?: true; advised?: true; planned?: true }
export interface Draft { id: string; decisions: string[]; targets: string[]; text: string }
export interface Discussion {
  id: string; scope: string | null; session: string | null; round: number;
  decisions: Decision[]; said: { role: 'agent' | 'captain'; text: string; question?: string }[];
  drafts: Draft[] | null; noChange: { decision: string; reason: string }[];
  /** Since the start, or since the person last asked to look further: the questions the agent brought up itself and asked one by one, and whether its list was shown. */
  own: number; planned: boolean;
}
export type Event =
  | { t: 'start'; scope: string | null } | { t: 'session'; id: string }
  | { t: 'round'; questions: Question[]; version: number; plan?: true } | { t: 'answers'; answers: Record<string, Answer>; version: number }
  | { t: 'say'; role: 'agent' | 'captain'; text: string; question?: string } | { t: 'reopen'; id: string } | { t: 'deeper' }
  | { t: 'drafts'; drafts: Draft[]; noChange: { decision: string; reason: string }[] } | { t: 'discard' }
  | { t: 'confirmed'; made: { draft: string; comment: string }[] };

/** The most questions in one round, and in the agent's list. */
const MAX_ROUND = 4;
export const MAX_PLAN = 12;
/** A question about a point the design leaves open has the comment's id; any other the agent brought up itself. */
export const isPointId = (id: string) => /^c\d+$/.test(id);

/** Decided, and neither a comment nor settled yet. */
export const due = (x: Decision) => x.status === 'decided' && !x.commentId && !x.settled;

// ---------------------------------------------------------------- shape of a line

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.every(isStr) ? [...v] : null);
const idOf = (v: unknown): v is string => isStr(v) && v.length > 0 && v.length <= 200;
/** The longest question, option or reason kept: the agent writes them, and the page shows them all. */
const MAX_FIELD = 4096;
const field = (s: string) => cut(s, MAX_FIELD);

function cleanOption(v: unknown): Option | null {
  if (!isObj(v) || !idOf(v.key) || !isStr(v.label) || !isStr(v.consequence) || (v.cost !== undefined && !isStr(v.cost))) return null;
  const targets = strs(v.targets);
  return targets && { key: v.key, label: field(v.label), consequence: field(v.consequence), ...(v.cost ? { cost: field(v.cost) } : {}), targets };
}

function cleanQuestion(v: unknown): Question | null {
  if (!isObj(v) || !idOf(v.id) || !isStr(v.title) || !isStr(v.question) || !isStr(v.why)) return null;
  const targets = strs(v.targets);
  const dependsOn = strs(v.dependsOn);
  if (!targets || !dependsOn || !Array.isArray(v.options)) return null;
  const options = v.options.map(cleanOption);
  if (options.length < 2 || options.length > 4 || options.some(o => !o)) return null;
  const opts = options as Option[];
  if (new Set(opts.map(o => o.key)).size !== opts.length) return null;
  return { id: v.id, title: field(v.title), question: field(v.question), why: field(v.why), targets, options: opts, dependsOn };
}

function cleanAnswer(v: unknown): Answer | null {
  if (!isObj(v)) return null;
  if (isStr(v.pick) && v.pick) return { pick: v.pick };
  if (isStr(v.own) && v.own.trim()) return { own: cut(v.own, MAX_OWN_CHARS) };
  if (v.skip === true) return { skip: true };
  return null;
}

function cleanDraft(v: unknown): Draft | null {
  if (!isObj(v) || !idOf(v.id) || !isStr(v.text) || !v.text.trim()) return null;
  const decisions = strs(v.decisions);
  const targets = strs(v.targets);
  if (!decisions || !decisions.length || !targets) return null;
  return { id: v.id, decisions, targets, text: capText(v.text) };
}

function cleanNoChange(v: unknown): { decision: string; reason: string }[] | null {
  if (!Array.isArray(v)) return null;
  const out: { decision: string; reason: string }[] = [];
  for (const x of v) {
    if (!isObj(x) || !idOf(x.decision) || !isStr(x.reason)) return null;
    out.push({ decision: x.decision, reason: field(x.reason) });
  }
  return out;
}

function list<T>(v: unknown, clean: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.map(clean);
  return out.every(x => x !== null) ? (out as T[]) : null;
}

/** An event with only well-typed fields, or null. Nothing else of the input is kept. */
function cleanEvent(v: unknown): Event | null {
  if (!isObj(v)) return null;
  switch (v.t) {
    case 'start':
      return v.scope === null || isStr(v.scope) ? { t: 'start', scope: v.scope } : null;
    case 'session':
      return idOf(v.id) ? { t: 'session', id: v.id } : null;
    case 'round': {
      const questions = list(v.questions, cleanQuestion);
      return questions && isVersion(v.version) ? { t: 'round', questions, version: v.version, ...(v.plan === true ? { plan: true as const } : {}) } : null;
    }
    case 'answers': {
      if (!isObj(v.answers) || !isVersion(v.version)) return null;
      // No prototype, so a `__proto__` key is a key like any other, and only ever an unknown question.
      const answers: Record<string, Answer> = Object.create(null);
      for (const [k, a] of Object.entries(v.answers)) {
        const c = cleanAnswer(a);
        if (!c) return null;
        answers[k] = c;
      }
      return { t: 'answers', answers, version: v.version };
    }
    case 'say': {
      if ((v.role !== 'agent' && v.role !== 'captain') || !isStr(v.text)) return null;
      if (v.question !== undefined && !isStr(v.question)) return null;
      // Cut on append and on read (the file may have been written by another hand).
      const text = capText(v.text);
      return v.question === undefined ? { t: 'say', role: v.role, text } : { t: 'say', role: v.role, text, question: v.question };
    }
    case 'reopen':
      return idOf(v.id) ? { t: 'reopen', id: v.id } : null;
    case 'drafts': {
      const drafts = list(v.drafts, cleanDraft);
      const noChange = cleanNoChange(v.noChange);
      return drafts && noChange ? { t: 'drafts', drafts, noChange } : null;
    }
    case 'discard':
    case 'deeper':
      return { t: v.t };
    case 'confirmed': {
      const made = list(v.made, m => (isObj(m) && idOf(m.draft) && idOf(m.comment) ? { draft: m.draft, comment: m.comment } : null));
      return made ? { t: 'confirmed', made } : null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- the fold

/** An event that is not added: `malformed` when it is no event at all, else not allowed at this point. */
export class EventError extends Error {
  constructor(
    message: string,
    readonly malformed = false,
  ) {
    super(message);
  }
}

const fail = (why: string): never => {
  throw new EventError(why);
};

/** What `reopen` withdraws: the decision and everything that depends on it, however damaged `dependsOn` is. */
function dependents(ds: Decision[], root: string): Set<string> {
  const seen = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of ds) if (!seen.has(d.question.id) && d.question.dependsOn.some(x => seen.has(x))) (seen.add(d.question.id), (grew = true));
  }
  return seen;
}

/**
 * The state after one event, or a throw when the event is not allowed. Pure: no clock, no
 * disk. The input is not changed.
 */
function apply(prev: Discussion, e: Event): Discussion {
  const d = structuredClone(prev);
  const find = (id: string) => d.decisions.find(x => x.question.id === id);
  switch (e.t) {
    case 'start':
      return fail('the discussion has started already');
    case 'session':
      d.session = e.id;
      return d;
    case 'round': {
      const max = e.plan ? MAX_PLAN : MAX_ROUND;
      if (e.questions.length < 1 || e.questions.length > max) fail(`a ${e.plan ? 'plan' : 'round'} has 1 to ${max} questions`);
      const ids = new Set<string>();
      for (const q of e.questions) {
        if (ids.has(q.id)) fail(`question ${q.id} is twice in the round`);
        ids.add(q.id);
      }
      for (const q of e.questions) {
        if (q.options.length < 2 || q.options.length > 4) fail(`question ${q.id} needs 2 to 4 options`);
        if (q.dependsOn.some(x => ids.has(x))) fail(`question ${q.id} depends on one in the same round`);
        const old = find(q.id);
        if (old && old.status !== 'open') fail(`question ${q.id} is already ${old.status}`);
      }
      for (const q of e.questions) {
        const next: Decision = { question: q, answer: null, status: 'open', version: e.version };
        const at = d.decisions.findIndex(x => x.question.id === q.id);
        const old = d.decisions[at];
        if (old && d.said.some(x => x.question === q.id) && (old.advised || old.question.options[0]!.label !== q.options[0]!.label)) next.advised = true;
        // One of the list that was talked over stays in it.
        if (e.plan || old?.planned) next.planned = true;
        if (!old && !e.plan && !isPointId(q.id)) d.own++;
        if (at >= 0) d.decisions[at] = next;
        else d.decisions.push(next);
      }
      if (e.plan) d.planned = true;
      d.round++;
      return d;
    }
    case 'answers': {
      const entries = Object.entries(e.answers);
      if (!entries.length) fail('no answers');
      for (const [id, a] of entries) {
        const x = find(id) ?? fail(`no question ${id}`);
        if (x.status !== 'open') fail(`question ${id} is already ${x.status}`);
        if ('pick' in a && !x.question.options.some(o => o.key === a.pick)) fail(`question ${id} has no option ${a.pick}`);
        x.answer = a;
        x.status = 'skip' in a ? 'skipped' : 'decided';
        x.version = e.version;
      }
      return d;
    }
    case 'say':
      d.said.push(e.question === undefined ? { role: e.role, text: e.text } : { role: e.role, text: e.text, question: e.question });
      return d;
    case 'reopen': {
      const root = find(e.id) ?? fail(`no question ${e.id}`);
      if (root.status === 'open') fail(`question ${e.id} is open already`);
      const gone = dependents(d.decisions, e.id);
      for (const x of d.decisions) {
        if (!gone.has(x.question.id)) continue;
        x.status = 'open';
        x.answer = null;
        // What its comment is or did in design.md stays; the next draft goes on from there.
        delete x.commentId;
        delete x.settled;
        delete x.planned; // taken up again: a question of its own now
      }
      // The drafts were made from decisions that are now withdrawn.
      d.drafts = null;
      d.noChange = [];
      return d;
    }
    case 'deeper':
      d.own = 0;
      d.planned = false;
      return d;
    case 'drafts': {
      const seen = new Set<string>();
      const settled = (id: string) => {
        const x = find(id);
        if (!x || x.status !== 'decided' || x.commentId) fail(`decision ${id} is not one that can become a comment`);
      };
      for (const dr of e.drafts) {
        if (seen.has(dr.id)) fail(`draft ${dr.id} is twice`);
        seen.add(dr.id);
        dr.decisions.forEach(settled);
      }
      for (const n of e.noChange) {
        const x = find(n.decision);
        if (!x || x.status === 'open') fail(`decision ${n.decision} is open or unknown`);
      }
      d.drafts = e.drafts;
      d.noChange = e.noChange;
      return d;
    }
    case 'discard':
      d.drafts = null;
      d.noChange = [];
      return d;
    case 'confirmed': {
      const drafts = d.drafts ?? fail('there are no drafts to confirm');
      for (const m of e.made) {
        const dr = drafts.find(x => x.id === m.draft) ?? fail(`no draft ${m.draft}`);
        for (const id of dr.decisions) {
          const x = find(id) ?? fail(`no question ${id}`);
          x.commentId = m.comment;
          delete x.settled; // an older log may draft one that was settled
        }
      }
      for (const n of d.noChange) {
        const x = find(n.decision);
        if (x?.status === 'decided' && !x.commentId) x.settled = true;
      }
      d.drafts = null;
      d.noChange = [];
      return d;
    }
  }
}

/** The fold of a log's text. No `start` line first means there is no discussion. */
function fold(id: string, text: string): Discussion | null {
  let d: Discussion | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue; // a torn line
    }
    const e = cleanEvent(raw);
    if (!e) continue;
    if (!d) {
      if (e.t === 'start') d = { id, scope: e.scope, session: null, round: 0, decisions: [], said: [], drafts: null, noChange: [], own: 0, planned: false };
      continue;
    }
    try {
      d = apply(d, e);
    } catch {
      // an event that was not allowed at that point
    }
  }
  return d;
}

// ---------------------------------------------------------------- the files

/** The shape `startDiscussion` makes: a timestamp, then a `-<n>` for each one made at the same instant. */
const ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d{1,6})*$/;
const isDiscussionId = (id: unknown): id is string => isStr(id) && id.length <= 80 && ID.test(id);

const folder = (dir: string) => join(dir, DISCUSS_DIR);
const fileOf = (dir: string, id: string) => {
  if (!isDiscussionId(id)) throw new Error(`not a discussion id: ${String(id).slice(0, 80)}`);
  return join(folder(dir), `${id}.jsonl`);
};

/** The kind of thing at a path, without following a link; null when nothing is there. */
function kind(p: string): 'file' | 'dir' | 'other' | null {
  let s;
  try {
    s = lstatSync(p);
  } catch {
    return null;
  }
  return s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other';
}

/** The log's text, or null when there is no regular file (a link is not followed). */
const textOf = (dir: string, id: string): string | null => {
  const p = fileOf(dir, id);
  return kind(folder(dir)) === 'dir' && kind(p) === 'file' ? readFileSync(p, 'utf8') : null;
};

/** Every discussion id on disk, newest last. Damaged ones are listed too: a new id must sort after them. */
function idsOnDisk(dir: string): string[] {
  const d = folder(dir);
  if (kind(d) !== 'dir') return [];
  return readdirSync(d)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => f.slice(0, -'.jsonl'.length))
    .filter(isDiscussionId)
    .filter(id => kind(join(d, `${id}.jsonl`)) === 'file')
    .sort();
}

export function readDiscussion(dir: string, id: string): Discussion | null {
  const text = textOf(dir, id);
  return text === null ? null : fold(id, text);
}

/** The newest discussion that has a `start` line, or null. */
export function currentDiscussion(dir: string): Discussion | null {
  for (const id of idsOnDisk(dir).reverse()) {
    const d = readDiscussion(dir, id);
    if (d) return d;
  }
  return null;
}

/** A question that was decided, with what was weighed: the evidence beside the spec. `confirmed`: it is a comment, or needs no change. */
export interface DecisionRecord {
  title: string; question: string; why: string; options: Pick<Option, 'label' | 'consequence' | 'cost'>[];
  /** The option chosen, or the person's own answer. */
  chosen: number | null; answer: string;
  talk: { role: 'agent' | 'captain'; text: string }[]; confirmed: boolean;
}

/** What was decided in every discussion of the design, oldest first. */
export function decisionRecords(dir: string): DecisionRecord[] {
  return idsOnDisk(dir).flatMap(id => {
    const d = readDiscussion(dir, id);
    return (d?.decisions ?? []).flatMap(({ question: q, status, answer, commentId, settled }) => {
      if (status !== 'decided' || !answer || 'skip' in answer) return [];
      const i = 'pick' in answer ? q.options.findIndex(o => o.key === answer.pick) : -1;
      const said = 'own' in answer ? answer.own : q.options[i]?.label;
      if (said === undefined) return [];
      return [{
        title: q.title, question: q.question, why: q.why, chosen: i < 0 ? null : i, answer: said, confirmed: !!commentId || !!settled,
        options: q.options.map(({ label, consequence, cost }) => ({ label, consequence, ...(cost ? { cost } : {}) })),
        talk: d!.said.filter(x => x.question === q.id).map(({ role, text }) => ({ role, text })),
      }];
    });
  });
}

/** Starts a new, empty discussion; it is the current one from now on. */
export function startDiscussion(dir: string, scope: string | null, now = new Date()): Discussion {
  const k = kind(folder(dir));
  if (k && k !== 'dir') throw new Error(`${DISCUSS_DIR} is not a folder`);
  mkdirSync(folder(dir), { recursive: true });
  const base = now.toISOString().replace(/[:.]/g, '-');
  const cur = idsOnDisk(dir).at(-1);
  let id = cur && cur >= base ? `${cur}-1` : base;
  for (let n = 2; existsSync(fileOf(dir, id)); n++) id = `${base}-${n}`;
  atomicWrite(fileOf(dir, id), `${JSON.stringify({ t: 'start', scope } satisfies Event)}\n`);
  return fold(id, readFileSync(fileOf(dir, id), 'utf8'))!;
}

/**
 * Adds one event and returns the new state. The event is checked first and nothing is
 * written when it is not allowed. The whole file is rewritten through atomicWrite, which
 * records the write as Specfit's, so an apply round running meanwhile does not take it
 * for the agent's.
 */
export function append(dir: string, id: string, event: Event): Discussion {
  const before = textOf(dir, id);
  if (before === null) throw new Error(`no discussion ${id}`);
  const prev = fold(id, before) ?? fail(`discussion ${id} has no start line`);
  const e = cleanEvent(event);
  if (!e) throw new EventError('not an event', true);
  const next = apply(prev, e);
  atomicWrite(fileOf(dir, id), `${before}${before && !before.endsWith('\n') ? '\n' : ''}${JSON.stringify(e)}\n`);
  return next;
}
