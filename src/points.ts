// The points a design leaves open: an import's "To confirm" comments, and the comments an apply
// round answered with a question. Each waits for the person's decision, which Discuss asks for with
// options. Until then it is not a change to make, so no round gets it: an agent
// could only ask again, or make the answer up.

import { dropEnd } from './text.ts';
import type { DesignDoc } from './model.ts';

/** How a comment the import agent leaves starts, in any of the languages. */
export const PENDING_RE = /^\s*(?:待確認|待确认|to confirm)\s*[：:]\s*/i;

export interface Point {
  /** The id of its comment, and of the question about it in a discussion. */
  id: string;
  targets: string[];
  /** What has to be decided. */
  text: string;
  /** The comment the agent asked about, when the question is the agent's. */
  comment?: string;
}

/** In the order of their numbers: an import puts the most important first. */
export function openPoints(doc: DesignDoc): Point[] {
  const asked = new Map(doc.questions.map(q => [q.for, q.text]));
  // The number the id ends with, read from the end (an id may be long).
  const n = (p: Point) => {
    const head = dropEnd(p.id, c => c >= '0' && c <= '9');
    return head.length < p.id.length ? Number(p.id.slice(head.length)) : Infinity;
  };
  return doc.comments.flatMap((c): Point[] => {
    if (c.status !== 'open') return [];
    const own = c.text.replace(PENDING_RE, '');
    const question = asked.get(c.id);
    if (question !== undefined) return [{ id: c.id, targets: c.target, text: question, comment: own }];
    return PENDING_RE.test(c.text) ? [{ id: c.id, targets: c.target, text: own }] : [];
  }).sort((a, b) => n(a) - n(b) || 0);
}

/** Whether a point is about `scope` (one element, or a whole block) or a part of it. */
export const pointIn = (p: Point, scope: string) => p.targets.some(t => t === scope || t.startsWith(`${scope}#`) || t.startsWith(`${scope}.`));

/** The open comments that say what to change. */
export function readyComments(doc: DesignDoc): DesignDoc['comments'] {
  const waiting = new Set(openPoints(doc).map(p => p.id));
  return doc.comments.filter(c => c.status === 'open' && !waiting.has(c.id));
}
