// Element-level diff between two versions of a design doc.

import { isBlock, type Block, type DesignDoc } from './model.ts';
import { PROSE_BLOCK_ID, targetOf } from './ids.ts';
import type { SeqItem } from './model.ts';
import { sampleJson } from './sample.ts';

function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x,
  );
}

function walkSeq(items: SeqItem[], fn: (it: SeqItem) => void): void {
  for (const it of items) {
    fn(it);
    if (it.type === 'alt') for (const b of it.branches) walkSeq(b.items, fn);
  }
}

/** target -> JSON of the element's own fields (nested child elements left out). */
export function ownFields(doc: DesignDoc): Map<string, string> {
  const out = new Map<string, string>();
  const put = (t: string, v: unknown) => out.set(t, stable(v));
  for (const n of doc.nodes) {
    if (!isBlock(n)) {
      if (n.id) put(targetOf('prose', PROSE_BLOCK_ID, n.id), { type: n.type, text: n.text, depth: n.depth });
      continue;
    }
    blockOwn(n, put, doc);
  }
  return out;
}

function blockOwn(b: Block, put: (t: string, v: unknown) => void, doc: DesignDoc): void {
  const t = (id: string) => targetOf(b.kind, b.id, id);
  switch (b.kind) {
    case 'flow':
      for (const n of b.nodes) put(t(n.id), n);
      for (const e of b.edges) put(t(e.id), e);
      break;
    case 'sequence':
      for (const a of b.actors) put(t(a.id), a);
      walkSeq(b.items, it => {
        if (!it.id) return;
        if (it.type === 'msg') put(t(it.id), it);
        else put(t(it.id), { conds: it.branches.map(br => br.cond) });
      });
      break;
    case 'erd':
      for (const tb of b.tables) {
        put(t(tb.id), { id: tb.id });
        for (const f of tb.fields) put(t(`${tb.id}.${f.name}`), f);
      }
      for (const r of b.rels) put(t(r.id), r);
      break;
    case 'openapi':
      for (const o of b.ops) {
        if (!o.id) continue;
        const { responses, ...own } = o;
        put(t(o.id), own);
        // The sample stands in for the schema behind a $ref, so editing a component marks the responses that return it.
        for (const r of responses) put(t(`${o.id}@${r.code}`), r.schema ? { ...r, body: sampleJson(r.schema, doc, r.example).lines } : r);
      }
      break;
    case 'redis':
      for (const k of b.keys) {
        const { fields, ...own } = k;
        put(t(k.key), own);
        for (const f of fields) put(t(`${k.key}.${f.name}`), f);
      }
      break;
  }
}

export function diffDocs(a: DesignDoc, b: DesignDoc): Map<string, 'new' | 'mod' | 'del'> {
  const before = ownFields(a);
  const after = ownFields(b);
  const out = new Map<string, 'new' | 'mod' | 'del'>();
  for (const [t, v] of after) {
    const old = before.get(t);
    if (old === undefined) out.set(t, 'new');
    else if (old !== v) out.set(t, 'mod');
  }
  for (const t of before.keys()) if (!after.has(t)) out.set(t, 'del');
  return out;
}
