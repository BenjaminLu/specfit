// Element targets (`<kind>:<blockId>#<elementId>`) and id assignment.

import { isBlock, redisElements, type Block, type DesignDoc, type ElementRef, type Kind, type SeqItem } from './model.ts';
import { parseDoc, partSource } from './parse/doc.ts';
import { addSeqIds } from './parse/mermaid-seq.ts';
import { addOperationIds } from './parse/openapi.ts';

export const PROSE_BLOCK_ID = 'doc';

export const targetOf = (kind: Kind, blockId: string, elementId: string) => `${kind}:${blockId}#${elementId}`;

function walkSeq(items: SeqItem[], fn: (it: SeqItem) => void): void {
  for (const it of items) {
    fn(it);
    if (it.type === 'alt') for (const b of it.branches) walkSeq(b.items, fn);
  }
}

function blockElements(b: Block): [string, string][] {
  switch (b.kind) {
    case 'flow': {
      const label = new Map(b.nodes.map(n => [n.id, n.label]));
      return [
        ...b.nodes.map((n): [string, string] => [n.id, n.label]),
        ...b.edges.map((e): [string, string] => [
          e.id,
          `${label.get(e.from) ?? e.from} → ${label.get(e.to) ?? e.to}${e.label ? `: ${e.label}` : ''}`,
        ]),
      ];
    }
    case 'sequence': {
      const label = new Map(b.actors.map(a => [a.id, a.label]));
      const out: [string, string][] = b.actors.map(a => [a.id, a.label]);
      walkSeq(b.items, it => {
        if (!it.id) return;
        if (it.type === 'msg') out.push([it.id, `${label.get(it.from) ?? it.from} → ${label.get(it.to) ?? it.to}: ${it.label}`]);
        else out.push([it.id, `alt ${it.branches.map(br => br.cond).join(' / ')}`]);
      });
      return out;
    }
    case 'erd':
      return [
        ...b.tables.flatMap((t): [string, string][] => [
          [t.id, t.id],
          ...t.fields.map((f): [string, string] => [`${t.id}.${f.name}`, `${t.id}.${f.name} ${f.type}`]),
        ]),
        ...b.rels.map((r): [string, string] => [r.id, `${r.from} → ${r.to}`]),
      ];
    case 'openapi':
      return b.ops
        .filter(o => o.id)
        .flatMap((o): [string, string][] => [
          [o.id, `${o.method} ${o.path}`],
          ...o.responses.map((r): [string, string] => [`${o.id}@${r.code}`, `${o.method} ${o.path} → ${r.code}`]),
        ]);
    case 'redis':
      return redisElements(b.keys);
  }
}

/** Every element that has an id, in document order. */
export function targetsOf(doc: DesignDoc): Map<string, ElementRef> {
  const out = new Map<string, ElementRef>();
  for (const n of doc.nodes) {
    if (isBlock(n)) {
      for (const [elementId, label] of blockElements(n)) {
        out.set(targetOf(n.kind, n.id, elementId), { kind: n.kind, blockId: n.id, elementId, label });
      }
    } else if (n.id) {
      out.set(targetOf('prose', PROSE_BLOCK_ID, n.id), { kind: 'prose', blockId: PROSE_BLOCK_ID, elementId: n.id, label: n.text });
    }
  }
  return out;
}

/** `<prefix><n>` with n one past the highest already used, so a deleted id is never reused. */
function nextNumbered(prefix: string, taken: Set<string>): string {
  let n = 1;
  for (const id of taken) {
    if (id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length))) n = Math.max(n, Number(id.slice(prefix.length)) + 1);
  }
  while (taken.has(prefix + n)) n++;
  const id = prefix + n;
  taken.add(id);
  return id;
}

/**
 * Gives an id to every heading, paragraph, sequence message / alt and OpenAPI
 * operation that lacks one. Existing ids and every other byte stay as they are.
 * Returns the new targets.
 */
export function assignIds(doc: DesignDoc): { doc: DesignDoc; added: string[] } {
  const added: string[] = [];
  const proseIds = new Set(doc.nodes.flatMap(n => (!isBlock(n) && n.id ? [n.id] : [])));

  const sources = doc.parts.map(part => {
    if (part.type !== 'node') return partSource(part);
    const n = part.node;
    if (!isBlock(n)) {
      if (n.id) return n.raw;
      const id = nextNumbered(`${n.type}-`, proseIds);
      added.push(targetOf('prose', PROSE_BLOCK_ID, id));
      // An @id line with an unsafe id (the node has none) gives its place to the new one.
      return `<!-- @id ${id} -->\n${n.raw.replace(/^<!-- @id \S+ -->[ \t]*\r?\n/u, '')}`;
    }
    if (n.kind === 'sequence' && !n.error) {
      const taken = new Set(blockElements(n).map(([id]) => id));
      const { raw, ids } = addSeqIds(n.raw, type => nextNumbered(type === 'msg' ? 'm' : 'alt', taken));
      added.push(...ids.map(id => targetOf('sequence', n.id, id)));
      return raw;
    }
    if (n.kind === 'openapi' && !n.error) {
      const { raw, ids } = addOperationIds(n.raw, new Set(n.ops.map(o => o.id).filter(Boolean)));
      added.push(...ids.map(id => targetOf('openapi', n.id, id)));
      return raw;
    }
    return n.raw;
  });

  if (!added.length) return { doc, added };
  const md = sources.join('');
  return { doc: parseDoc(md), added };
}
