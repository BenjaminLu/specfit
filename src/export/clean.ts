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
/** A marker the parser did not take as one (e.g. in the middle of a paragraph), or a stray half of one. */
const LEFTOVER_MARKER = /[ \t]*<!-- @sf-(comment|question)\b[\s\S]*?<!-- \/@sf-\1 -->|[ \t]*<!-- \/?@sf-(?:comment|question)\b[\s\S]*?-->/g;

export { cleanMermaid };

/** Prose text without any comment or question marker left in it. */
export const stripMarkers = (text: string) => text.replace(LEFTOVER_MARKER, '');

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
