// The clean design.md: the same document without the review layer. Comment and
// question markers go (each with the line it owned), and so do the `<!-- @id … -->`
// lines before headings and paragraphs and the `%% @id …` lines in Mermaid; a
// marker the parser left inside a paragraph goes too. Every other byte stays, so
// the result still parses as a design. With `keepComments`, the markers stay and
// only the ids go.

import { isBlock, type Block, type DesignDoc } from '../model.ts';
import { partSource } from '../parse/doc.ts';
import { cleanMermaid } from './clean-mermaid.ts';

const PROSE_ID_LINE = /^<!-- @id \S+ -->[ \t]*\r?\n/gm;
const MARKER_START = /<!-- (\/?)@sf-(comment|question)\b/g;

/** Where each of `needle` starts in `s`, in order. */
function starts(s: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = s.indexOf(needle); i >= 0; i = s.indexOf(needle, i + 1)) out.push(i);
  return out;
}

export { cleanMermaid };

/**
 * Prose text without any comment or question marker left in it: a marker the parser did not take as one
 * (in the middle of a paragraph), with what it holds up to its closing tag, or a stray half of one up to
 * its `-->`; and the blanks before it. The same as
 * /[ \t]*<!-- @sf-(comment|question)\b[\s\S]*?<!-- \/@sf-\1 -->|[ \t]*<!-- \/?@sf-(?:comment|question)\b[\s\S]*?-->/g,
 * in one pass: each end is looked up in a list of where they are, never searched for from each marker.
 */
export function stripMarkers(text: string): string {
  const ends = { comment: starts(text, '<!-- /@sf-comment -->'), question: starts(text, '<!-- /@sf-question -->'), arrow: starts(text, '-->') };
  const at = { comment: 0, question: 0, arrow: 0 };
  const next = (k: keyof typeof ends, from: number) => {
    const list = ends[k];
    while (at[k] < list.length && list[at[k]]! < from) at[k]++;
    return list[at[k]];
  };
  let out = '';
  let last = 0;
  for (const m of text.matchAll(MARKER_START)) {
    if (m.index < last) continue;
    const from = m.index + m[0].length;
    const kind = m[2] as 'comment' | 'question';
    const close = m[1] ? undefined : next(kind, from);
    const end = close !== undefined ? close + `<!-- /@sf-${kind} -->`.length : ((a: number | undefined) => (a === undefined ? undefined : a + 3))(next('arrow', from));
    if (end === undefined) continue;
    let start = m.index;
    while (start > last && (text[start - 1] === ' ' || text[start - 1] === '\t')) start--;
    out += text.slice(last, start);
    last = end;
  }
  return out + text.slice(last);
}

/** A block's text as it goes into an export. */
export const cleanBlock = (b: Block) => (b.kind === 'flow' || b.kind === 'sequence' ? cleanMermaid(b.raw) : b.raw);

export function cleanDesign(doc: DesignDoc, opts: { keepComments?: boolean } = {}): string {
  let out = '';
  let dropped = false;
  for (const p of doc.parts) {
    let text: string;
    if (p.type === 'comment' || p.type === 'question') {
      if (!opts.keepComments) {
        dropped = true;
        continue;
      }
      text = partSource(p);
    } else if (p.type === 'node') {
      text = isBlock(p.node) ? cleanBlock(p.node) : p.node.raw.replace(PROSE_ID_LINE, '');
    } else {
      text = p.text.replace(PROSE_ID_LINE, '');
    }
    if (!opts.keepComments && !(p.type === 'node' && isBlock(p.node))) text = stripMarkers(text);
    // A dropped marker owned its own line: drop that line's end with it, and a blank
    // line after it when one already comes before it.
    if (dropped && (out === '' || out.endsWith('\n'))) text = text.replace(/^\r?\n/, '');
    if (dropped && (out === '' || /\n\r?\n$/.test(out))) text = text.replace(/^(\r?\n)+/, '');
    dropped = false;
    out += text;
  }
  return out;
}
