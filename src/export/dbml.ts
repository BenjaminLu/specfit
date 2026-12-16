// schema.dbml: the design's data model. One ER block is exported as written; several
// are joined in document order, each under a `// erd id=…` line. A block that does
// not parse is left out of a join and named instead, so the file stays valid DBML.

import { isBlock, type DesignDoc, type ErdBlock } from '../model.ts';

const withEol = (s: string) => (s === '' || s.endsWith('\n') ? s : `${s}\n`);

export function dbmlText(doc: DesignDoc): string {
  const blocks = doc.nodes.filter(isBlock).filter((b): b is ErdBlock => b.kind === 'erd');
  if (!blocks.length) return '';
  if (blocks.length === 1) return blocks[0]!.raw;
  return blocks
    .map(b =>
      b.error
        ? `// erd id=${b.id} is left out: it does not parse (line ${b.error.line}: ${b.error.message.replace(/\s+/g, ' ')}).\n`
        : `// erd id=${b.id}\n${withEol(b.raw)}`,
    )
    .join('\n');
}
