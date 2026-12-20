// Leaving comment and question markers out of design.md, for what goes to the page: an exported design
// leaves the captain's comments behind, and Markdown shown read-only does not print markers. Only
// serializeDoc here, never parseDoc, so the page's bundle stays without the block parsers.

import type { DesignDoc, Part } from '../model.ts';
import { serializeDoc } from './doc.ts';
import { REFS_END, REFS_START } from '../refs-markers.ts';

const source = (p: Part) => serializeDoc({ title: '', nodes: [], comments: [], questions: [], parts: [p] });

/** design.md without every comment and question, whatever its status, and the lines they owned: what leaves this machine. */
export function withoutComments(doc: DesignDoc): string {
  const kept: Part[] = [];
  let dropped = false;
  for (const p of doc.parts) {
    if (p.type === 'comment' || p.type === 'question') {
      dropped = true;
      continue;
    }
    // A marker owned its own line: the newline after it goes with it, as the store removes one.
    const prev = kept.at(-1);
    const prevEnds = !prev || source(prev) === '' || source(prev).endsWith('\n');
    kept.push(dropped && p.type === 'text' && p.text.startsWith('\n') && prevEnds ? { type: 'text', text: p.text.slice(1) } : p);
    dropped = false;
  }
  return serializeDoc({ ...doc, parts: kept });
}

const MARKER_START = /<!-- @sf-(comment|question)\b/g;

/**
 * `s` without its markers, each from its start to its closing tag, as
 * .replace(/<!-- @sf-(comment|question)\b[\s\S]*?<!-- \/@sf-\1 -->/g, '') in one pass: the next closing tag
 * of each kind is remembered, not searched for again from each marker.
 */
function dropMarkers(s: string): string {
  const next = { comment: -1, question: -1 };
  let out = '';
  let last = 0;
  for (const m of s.matchAll(MARKER_START)) {
    if (m.index < last) continue;
    const kind = m[1] as 'comment' | 'question';
    const tag = `<!-- /@sf-${kind} -->`;
    const from = m.index + m[0].length;
    if (next[kind] < from) {
      const at = s.indexOf(tag, from);
      next[kind] = at < 0 ? Infinity : at;
    }
    if (next[kind] === Infinity) continue;
    out += s.slice(last, m.index);
    last = next[kind] + tag.length;
  }
  return out + s.slice(last);
}

const MARKER_LINE = new RegExp(`^(?:<!-- @id \\S+ -->|${REFS_START}|${REFS_END})[ \\t]*$`);

/** Markdown with its marker comments gone (ids, comments, questions, the References markers), a line that held only one with it. Fenced code is text, and stays as it is. */
export function withoutMarkers(md: string): string {
  let fence: string | null = null;
  return md
    .split('\n')
    .flatMap(l => {
      const f = /^\s*(`{3,}|~{3,})/.exec(l)?.[1];
      if (fence) {
        if (f && f[0] === fence[0] && f.length >= fence.length) fence = null;
        return [l];
      }
      if (f) {
        fence = f;
        return [l];
      }
      if (MARKER_LINE.test(l)) return [];
      const left = dropMarkers(l);
      return left === l || left.trim() ? [left] : [];
    })
    .join('\n');
}
