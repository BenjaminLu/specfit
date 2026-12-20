// Taking comment and question markers out of design.md, kept apart from the store so the page can
// use it too: an exported design leaves the captain's comments behind, and Markdown shown read-only
// does not print markers.

import type { DesignDoc, Part } from '../model.ts';
import { parseDoc, serializeDoc } from './doc.ts';
import { REFS_END, REFS_START } from '../refs-markers.ts';

/** `doc` without comment `id`, the agent's question about it, and the lines they owned. */
export const removeComment = (doc: DesignDoc, id: string): DesignDoc =>
  removeMarkers(doc, p => (p.type === 'comment' && p.comment.id === id) || (p.type === 'question' && p.question.for === id));

/** `doc` without every comment and question, whatever its status: what leaves this machine. */
export const withoutComments = (doc: DesignDoc): DesignDoc => removeMarkers(doc, p => p.type === 'comment' || p.type === 'question');

export function removeMarkers(doc: DesignDoc, which: (p: Part) => boolean): DesignDoc {
  const i = doc.parts.findIndex(which);
  if (i < 0) return doc;
  const parts = [...doc.parts];
  parts.splice(i, 1);
  // The marker owned its own line: drop that line's newline with it.
  const next = parts[i];
  const prev = parts[i - 1];
  const prevEnds = !prev || sourceEnd(prev) === '' || sourceEnd(prev).endsWith('\n');
  if (next?.type === 'text' && next.text.startsWith('\n') && prevEnds) parts[i] = { type: 'text', text: next.text.slice(1) };
  return removeMarkers(reparse({ ...doc, parts }), which);
}

/** Re-derives nodes/comments/questions from edited parts. */
export const reparse = (doc: DesignDoc): DesignDoc => parseDoc(serializeDoc(doc));

export function sourceEnd(p: Part): string {
  return serializeDoc({ title: '', nodes: [], comments: [], questions: [], parts: [p] });
}

const MARKER = /<!-- @sf-(comment|question)\b[\s\S]*?<!-- \/@sf-\1 -->/g;
const MARKER_LINE = new RegExp(`^(?:<!-- @id \\S+ -->|${REFS_START}|${REFS_END})[ \\t]*$`);

/** Markdown with its marker comments gone (ids, comments, questions, the References markers), a line that held only one with it. */
export function withoutMarkers(md: string): string {
  return md
    .split('\n')
    .flatMap(l => {
      if (MARKER_LINE.test(l)) return [];
      const left = l.replace(MARKER, '');
      return left === l || left.trim() ? [left] : [];
    })
    .join('\n');
}
