// The agent side of a discussion (design §4.3): what a session is, whatever runs it
// (src/discuss/sdk.ts, or the fake one in the tests), and the checks, without an LLM, on
// what the agent hands over. A check answers null, or a sentence the agent can act on: it
// goes back as the tool's result, and nothing reaches the person.

import type { TurnEnd } from '../sdk.ts';
import type { PermissionAnswer, PermissionAsk, PermissionDenied, ToolStep } from '../agent-tools.ts';
import { PENDING_RE } from '../points.ts';
import { due, isPointId, MAX_PLAN, type Discussion, type Draft, type Question } from './log.ts';

export interface Handlers {
  /** null = shown; a string = why it is refused, returned to the agent. */
  onRound(qs: Question[]): string | null;
  /** The list of what the agent would settle by itself, which the person accepts as a whole. */
  onPlan(qs: Question[]): string | null;
  onDrafts(d: Draft[], noChange: { decision: string; reason: string }[]): string | null;
  onText(text: string): void;
  /** A built-in tool call, an ask the person answers, a call refused (src/sdk.ts). */
  onTool?(step: ToolStep): void;
  onAsk?(ask: PermissionAsk, signal: AbortSignal): Promise<PermissionAnswer>;
  onDenied?(denied: PermissionDenied): void;
  /** The hosts the browser may open without asking (src/agent-tools.ts trustedHosts). */
  trusted?(): Iterable<string>;
}
export type { TurnEnd };
/**
 * One turn at a time. `stop` ends the running turn, and the next `send` goes on from the last turn
 * that ended well; before the first such turn there is nothing to go on from, so the next message
 * must be a `firstMessage` again. So it must after `gone`: the native session is not there any more.
 * A message sent once the round is shown, while its turn is still ending, waits for that end, and
 * fails with it. `askedBack`: the message is the person's own question, whose answer is never dropped.
 */
export interface Session { send(text: string, opts?: { askedBack?: boolean }): Promise<TurnEnd>; stop(): void; close(): void }
export type OpenSession = (o: { system: string; model?: string; resume: string | null; handlers: Handlers; design?: string }) => Session;

/** The first id in `ids` that comes twice. */
const twice = (ids: string[]) => ids.find((id, i) => ids.indexOf(id) !== i);
const unknown = (ids: string[], known: Set<string>) => ids.find(id => !known.has(id));
const noSuch = (target: string) => `${target} is not an element of the design; use a target that is in the current text`;

/** How many questions of its own the agent may ask one by one; the rest goes in its list. So a discussion ends. */
export const MAX_OWN = 3;

/** What is wrong with a question itself, in a round or in the list. */
function checkQuestion(q: Question, status: Map<string, string>, known: Set<string>): string | null {
  const at = `question ${q.id}`;
  if (q.options.length < 2 || q.options.length > 4) return `${at} needs 2 to 4 options, not ${q.options.length}`;
  const key = twice(q.options.map(o => o.key));
  if (key !== undefined) return `${at} has the option key ${key} twice`;
  if (!q.targets.length) return `${at} needs at least one target: the element it is about`;
  const bad = unknown([...q.targets, ...q.options.flatMap(o => o.targets)], known);
  if (bad !== undefined) return `${at}: ${noSuch(bad)}`;
  const dep = q.dependsOn.find(id => status.get(id) !== 'decided');
  if (dep !== undefined) return `${at} depends on ${dep}, which is not a decided question; ask it in a later round, or leave ${dep} out of dependsOn`;
  return null;
}

/**
 * Why this round cannot be shown, or null. A question that is still open may be asked again under its id.
 * `again`: this turn has shown a round already, so it may only do that. `points`: the ids of what the design leaves open (src/points.ts).
 */
export function checkRound(qs: Question[], d: Discussion, known: Set<string>, again = false, points: Set<string> = new Set()): string | null {
  if (qs.length < 1 || qs.length > 4) return `a round has 1 to 4 questions, not ${qs.length}`;
  const dup = twice(qs.map(q => q.id));
  if (dup !== undefined) return `the question id ${dup} is twice in this round`;
  const status = new Map(d.decisions.map(x => [x.question.id, x.status]));
  for (const q of qs) {
    const at = `question ${q.id}`;
    const old = status.get(q.id);
    if (again && old !== 'open') return `${at} is new, and this turn has shown a round already; ask it in the next one`;
    if (!old && isPointId(q.id) && !points.has(q.id)) return `${at}: an id like ${q.id} is only for the open point of that name; give it another id`;
    if (old && old !== 'open') return `${at} is already ${old}; a new question needs a new id`;
    const why = checkQuestion(q, status, known);
    if (why !== null) return why;
  }
  const own = qs.filter(q => !status.has(q.id) && !isPointId(q.id)).length;
  if (own && d.own + own > MAX_OWN) {
    const left = Math.max(0, MAX_OWN - d.own);
    return `you may ask ${left ? `only ${left} more` : 'no more'} of your own questions one by one; ${d.planned ? 'the plan was shown already, so leave the rest out and close the discussion' : 'put the rest in propose_plan, each with what you recommend'}`;
  }
  return null;
}

/** Why the agent's list cannot be shown, or null. It comes once, after the points the design leaves open. `again` and `points` as in `checkRound`. */
export function checkPlan(qs: Question[], d: Discussion, known: Set<string>, again = false, points: Set<string> = new Set()): string | null {
  if (d.planned) return 'the plan was shown already, and comes once; leave the rest out and close the discussion';
  if (again) return 'this turn has shown questions already; show the plan in a later turn';
  const asked = new Map(d.decisions.map(x => [x.question.id, x.status]));
  const wait = d.scope === null ? [...points].find(id => !asked.has(id)) : undefined;
  if (wait !== undefined) return `the open point ${wait} has not been asked yet; ask about the open points first`;
  if (qs.length < 1 || qs.length > MAX_PLAN) return `a plan has 1 to ${MAX_PLAN} items, not ${qs.length}`;
  const dup = twice(qs.map(q => q.id));
  if (dup !== undefined) return `the id ${dup} is twice in this plan`;
  for (const q of qs) {
    if (asked.has(q.id) || isPointId(q.id)) return `${q.id} is the id of a question or an open point; an item of the plan needs a new id`;
    const why = checkQuestion(q, asked, known);
    if (why !== null) return why;
  }
  return null;
}

/** Why these drafts cannot be shown, or null: every target exists and every decision is accounted for, once. */
export function checkDrafts(ds: Draft[], noChange: { decision: string; reason: string }[], d: Discussion, known: Set<string>): string | null {
  const id = twice(ds.map(x => x.id));
  if (id !== undefined) return `the draft id ${id} is used twice`;
  const left = new Set(d.decisions.filter(due).map(x => x.question.id));
  const drafted = new Set<string>();
  const byTargets = new Map<string, string>();
  for (const x of ds) {
    const at = `draft ${x.id}`;
    if (!x.text.trim()) return `${at} has no text`;
    if (PENDING_RE.test(x.text) || /[?？]\s*$/.test(x.text)) return `${at} is a question; a comment says what to change. Write the decision, or leave what is not decided out`;
    if (!x.targets.length) return `${at} needs at least one target`;
    const bad = unknown(x.targets, known);
    if (bad !== undefined) return `${at}: ${noSuch(bad)}`;
    const same = JSON.stringify([...new Set(x.targets)].sort());
    const other = byTargets.get(same);
    if (other !== undefined) return `drafts ${other} and ${x.id} have the same targets; make them one draft that names the decisions of both`;
    byTargets.set(same, x.id);
    if (!x.decisions.length) return `${at} names no decision`;
    for (const q of x.decisions) {
      if (!left.has(q)) return `${at} names ${q}, which is not a decision waiting to become a comment`;
      if (drafted.has(q)) return `decision ${q} is in two drafts; put all of it in one`;
    }
    x.decisions.forEach(q => drafted.add(q));
  }
  for (const n of noChange) {
    if (!d.decisions.some(x => x.question.id === n.decision && x.status !== 'open')) return `noChange names ${n.decision}, which is not a settled question`;
    if (drafted.has(n.decision)) return `decision ${n.decision} is both in a draft and in noChange; keep one`;
  }
  const missing = [...left].find(q => !drafted.has(q) && !noChange.some(n => n.decision === q));
  return missing === undefined ? null : `decision ${missing} is in no draft; add it to one, or to noChange with the reason`;
}
