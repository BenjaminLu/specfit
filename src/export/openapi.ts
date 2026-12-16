// openapi.yaml: the design's OpenAPI. One block is exported as written. Several are
// merged into one document: paths, components and `security` from every block that
// parses, the first block winning where two define the same thing; info, servers
// and everything else come from the first block. A block that does not parse is
// left out and named in a comment at the top.

import { parse, stringify } from 'yaml';
import { isBlock, type ApiBlock, type DesignDoc } from '../model.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);

/** Adds `from`'s keys missing in `into`, one level down for the keys listed in `deep`. */
function mergeInto(into: Obj, from: Obj, deep: string[]): void {
  for (const [k, v] of Object.entries(from)) {
    const cur = obj(into[k]);
    if (deep.includes(k) && cur && obj(v)) mergeInto(cur, obj(v)!, []);
    else if (!(k in into)) into[k] = v;
  }
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function openapiText(doc: DesignDoc): string {
  const blocks = doc.nodes.filter(isBlock).filter((b): b is ApiBlock => b.kind === 'openapi');
  if (!blocks.length) return '';
  if (blocks.length === 1) return blocks[0]!.raw;

  const head: string[] = [`# Merged from the OpenAPI blocks ${blocks.map(b => b.id).join(', ')}.`];
  let merged: Obj | undefined;
  for (const b of blocks) {
    const root = b.error ? undefined : obj(parse(b.raw));
    if (!root) {
      head.push(`# Left out: block ${b.id} does not parse${b.error ? ` (line ${b.error.line}: ${b.error.message.replace(/\s+/g, ' ')})` : ''}.`);
      continue;
    }
    if (!merged) {
      merged = structuredClone(root);
      continue;
    }
    const paths = (merged.paths = obj(merged.paths) ?? {});
    for (const [path, item] of Object.entries(obj(root.paths) ?? {})) {
      const cur = obj(paths[path]);
      if (cur && obj(item)) mergeInto(cur, obj(item)!, []);
      else if (!cur) paths[path] = item;
    }
    const components = (merged.components = obj(merged.components) ?? {});
    mergeInto(components, obj(root.components) ?? {}, Object.keys(obj(root.components) ?? {}));
    if (Array.isArray(root.security)) {
      const sec = (merged.security = Array.isArray(merged.security) ? merged.security : []) as unknown[];
      for (const r of root.security) if (!sec.some(x => sameJson(x, r))) sec.push(r);
    }
  }
  return `${head.join('\n')}\n${merged ? stringify(merged, { lineWidth: 0 }) : ''}`;
}
