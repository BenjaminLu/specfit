// What changed, read back from the version history: an apply round's changes grouped
// by the comment they answer (groupChanges, which the page's "changes" panel uses
// too), the rounds between two versions, and changes.md, the summary of the last
// round for readers who only want the difference.
//
// A chat round's note carries the start of the captain's message; the conversation
// stays on this machine, so nothing here ever quotes a note.

import { dropEnd, isNewline } from '../text.ts';
import { relatedOf } from '../check.ts';
import { diffDocs } from '../diff.ts';
import { targetsOf } from '../ids.ts';
import type { Comment, DesignDoc } from '../model.ts';
import { parseDoc } from '../parse/doc.ts';
import type { VersionEntry } from '../store.ts';
import type { Words } from './i18n.ts';

export type Change = 'new' | 'mod' | 'del';

const blockOf = (t: string) => (t.includes('#') ? t.slice(0, t.indexOf('#')) : t);
/** `erd:core#bookings` covers `erd:core#bookings.status`; `openapi:api#postBookings` covers `…@409`. */
const covers = (a: string, b: string) => a === b || b.startsWith(`${a}.`) || b.startsWith(`${a}@`) || a.startsWith(`${b}.`) || a.startsWith(`${b}@`);

export interface ChangeGroup {
  /** The comment the changes answer; null for changes no comment points at. */
  src: string | null;
  items: { target: string; kind: Change; collateral: boolean }[];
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
export function groupChanges(doc: DesignDoc, before: DesignDoc | null, diff: Map<string, Change>, note: string): ChangeGroup[] | null {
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

/** The part of DesignStore the history readers need. */
export interface HistorySource {
  history(): VersionEntry[];
  readVersion(v: number): string;
}

export interface Round {
  /** The version the round made, and the one before it. */
  v: number;
  prev: number;
  kind: 'apply' | 'chat' | 'other';
  before: DesignDoc;
  after: DesignDoc;
  diff: Map<string, Change>;
  /** For an apply round, groupChanges; otherwise one group with no comment. */
  groups: ChangeGroup[];
}

const kindOf = (note: string): Round['kind'] => (/^apply c\d/.test(note) ? 'apply' : note.startsWith('chat:') ? 'chat' : 'other');

function roundAt(src: HistorySource, history: VersionEntry[], i: number): Round {
  const e = history[i]!;
  const prev = history[i - 1]!;
  const before = parseDoc(src.readVersion(prev.v));
  const after = parseDoc(src.readVersion(e.v));
  const diff = diffDocs(before, after);
  const groups = groupChanges(after, before, diff, e.note) ?? (diff.size ? [{ src: null, items: [...diff].map(([target, kind]) => ({ target, kind, collateral: false })) }] : []);
  return { v: e.v, prev: prev.v, kind: kindOf(e.note), before, after, diff, groups };
}

/** Every version after `from` up to and including `to`, in history order; [] when `from` is not before `to`. */
export function roundsBetween(src: HistorySource, from: number, to: number): Round[] {
  const history = src.history();
  const i = history.findIndex(e => e.v === from);
  const j = history.findIndex(e => e.v === to);
  if (i < 0 || j <= i) return [];
  const out: Round[] = [];
  for (let k = i + 1; k <= j; k++) out.push(roundAt(src, history, k));
  return out;
}

/** The latest apply or chat round at or before version `current`. */
export function lastRound(src: HistorySource, current: number): Round | null {
  const history = src.history();
  for (let k = history.findIndex(e => e.v === current); k > 0; k--) {
    if (kindOf(history[k]!.note) !== 'other') return roundAt(src, history, k);
  }
  return null;
}

/** `App → Booking API: POST /bookings (`sequence:booking#m4`)`. */
export function labelOf(target: string, w: Words, ...docs: DesignDoc[]): string {
  for (const d of docs) {
    const ref = targetsOf(d).get(target);
    if (ref) return w.Tf('{l} ({t})', '{l}（{t}）', { l: oneLine(ref.label), t: `\`${target}\`` });
  }
  return `\`${target}\``;
}

export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export const changeWord = (k: Change, w: Words) => (k === 'new' ? w.T('New', '新增') : k === 'mod' ? w.T('Changed', '修改') : w.T('Removed', '刪除'));

export function changeLine(item: ChangeGroup['items'][number], w: Words, ...docs: DesignDoc[]): string {
  return `- ${changeWord(item.kind, w)}${w.T(': ', '：')}${labelOf(item.target, w, ...docs)}${item.collateral ? w.T(' (follows from it)', '（連帶）') : ''}`;
}

export function commentHeading(c: Comment | undefined, id: string, w: Words): string {
  return c ? w.Tf('Comment {id}: {text}', '評論 {id}：{text}', { id, text: oneLine(c.text) }) : w.Tf('Comment {id}', '評論 {id}', { id });
}

export function changesMd(src: HistorySource, current: number, w: Words): string {
  const r = lastRound(src, current);
  if (!r) return `${w.T('# Changes', '# 改動摘要')}\n\n${w.Tf('No round has changed the design yet. The design is at v{v}.', '還沒有任何一輪改過設計。目前是 v{v}。', { v: current })}\n`;
  const L = [w.Tf('# Changes: v{a} → v{b}', '# 改動摘要：v{a} → v{b}', { a: r.prev, b: r.v }), ''];
  if (r.kind === 'apply') {
    const ids = r.groups.flatMap(g => (g.src ? [g.src] : []));
    L.push(w.Tf('A round that applied comments {ids}.', '套用評論 {ids} 的一輪。', { ids: ids.join(w.T(', ', '、')) }));
  } else {
    L.push(w.T('A round from the conversation with the agent.', '和 agent 對話的一輪。'));
  }
  if (r.v !== current) L.push(w.Tf('The design is now at v{v}; this covers only v{a} → v{b}.', '設計目前是 v{v}；這份摘要只涵蓋 v{a} → v{b}。', { v: current, a: r.prev, b: r.v }));
  L.push('');
  if (!r.groups.length) L.push(w.T('The round changed nothing in the design.', '這一輪沒有改到設計。'), '');
  for (const g of r.groups) {
    if (g.src) {
      const c = r.after.comments.find(x => x.id === g.src) ?? r.before.comments.find(x => x.id === g.src);
      L.push(`## ${commentHeading(c, g.src, w)}`);
      if (c?.target.length) L.push(`${w.T('On', '對象')}${w.T(': ', '：')}${c.target.map(t => labelOf(t, w, r.after, r.before)).join(w.T('; ', '；'))}`, '');
    } else {
      L.push(`## ${w.T('Changes no comment asked for', '沒有對應評論的改動')}`);
    }
    if (g.question) {
      for (const q of r.after.questions.filter(x => x.for === g.src)) L.push(`- ${w.T('Not changed; the agent asked', '沒有改，agent 反問')}${w.T(': ', '：')}${oneLine(q.text)}`);
    }
    for (const it of g.items) L.push(changeLine(it, w, r.after, r.before));
    L.push('');
  }
  return `${dropEnd(L.join('\n'), isNewline)}\n`;
}
