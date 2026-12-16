// The clean design.md: the same document without the review layer. Comment and
// question markers go (each with the line it owned), and so do the `<!-- @id … -->`
// lines before headings and paragraphs and the `%% @id …` lines in Mermaid. Every
// other byte stays, so the result still parses as a design. With `keepComments`,
// the markers stay and only the ids go.

import { isBlock, type Block, type DesignDoc } from '../model.ts';
import { partSource } from '../parse/doc.ts';

const PROSE_ID_LINE = /^<!-- @id \S+ -->[ \t]*\r?\n/gm;
const MERMAID_ID_LINE = /^[ \t]*%%[ \t]*@id[ \t]+\S+[ \t]*\r?\n/gm;

/** A Mermaid block's text without its `%% @id` lines. */
export const cleanMermaid = (raw: string) => raw.replace(MERMAID_ID_LINE, '');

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
    // A dropped marker owned its own line: drop that line's end with it, and a blank
    // line after it when one already comes before it.
    if (dropped && (out === '' || out.endsWith('\n'))) text = text.replace(/^\r?\n/, '');
    if (dropped && (out === '' || /\n\r?\n$/.test(out))) text = text.replace(/^(\r?\n)+/, '');
    dropped = false;
    out += text;
  }
  return out;
}
