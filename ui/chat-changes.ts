// What a reply changed, as the few lines a person reads. The server lists every element: a removed
// table comes with each of its fields, a removed sequence with each of its messages. Here a block added
// or removed whole is one line, and a part counts under the element it belongs to.

import type { ChatChange } from '../src/chat.ts';
import { isBlock, redisElements, type DesignDoc, type SeqItem } from '../src/model.ts';

export interface ChangeRow {
  target: string;
  kind: ChatChange['kind'];
  collateral: boolean;
  /** The whole block of `target`, by its id. */
  block?: string;
  /** How many more changes this line stands for. */
  parts: number;
}

const split = (t: string) => {
  const at = t.indexOf('#');
  return { block: t.slice(0, at), kind: t.slice(0, t.indexOf(':')), id: t.slice(at + 1) };
};

/** Every element of `doc` that has an id, with the label the views give it. */
export function labelsOf(doc: DesignDoc): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of doc.nodes) {
    if (!isBlock(b)) {
      if (b.id) out.set(`prose:doc#${b.id}`, b.text.length > 40 ? `${b.text.slice(0, 40)}…` : b.text);
      continue;
    }
    const put = (id: string, label: string) => id && out.set(`${b.kind}:${b.id}#${id}`, label);
    if (b.kind === 'flow') {
      const name = new Map(b.nodes.map(n => [n.id, n.label]));
      for (const n of b.nodes) put(n.id, n.label);
      for (const e of b.edges) put(e.id, `${name.get(e.from) ?? e.from} → ${name.get(e.to) ?? e.to}`);
    } else if (b.kind === 'sequence') {
      const name = new Map(b.actors.map(a => [a.id, a.label]));
      for (const a of b.actors) put(a.id, a.label);
      const walk = (items: SeqItem[]) => {
        for (const it of items) {
          if (it.type === 'msg') put(it.id, `${name.get(it.from) ?? it.from} → ${name.get(it.to) ?? it.to}: ${it.label}`);
          else {
            put(it.id, `alt [${it.branches[0]?.cond ?? ''}]`);
            for (const br of it.branches) walk(br.items);
          }
        }
      };
      walk(b.items);
    } else if (b.kind === 'erd') {
      for (const t of b.tables) {
        put(t.id, t.id);
        for (const f of t.fields) put(`${t.id}.${f.name}`, `${t.id}.${f.name}`);
      }
      for (const r of b.rels) put(r.id, `${r.from} → ${r.to}`);
    } else if (b.kind === 'redis') {
      for (const [id, label] of redisElements(b.keys)) put(id, label);
    } else {
      for (const o of b.ops) {
        if (!o.id) continue;
        put(o.id, `${o.method} ${o.path}`);
        for (const r of o.responses) put(`${o.id}@${r.code}`, `${o.method} ${o.path} → ${r.code}`);
      }
    }
  }
  return out;
}

const ORDER = { del: 0, new: 1, mod: 2 };

/**
 * `changes` as lines, removed first: what is gone is what a person would undo. `before`: the labels of the version they were made on, which
 * say whether a block is new or gone whole; without them every block's changes are listed by element.
 */
export function foldChanges(changes: ChatChange[], before: Map<string, string> | null): ChangeRow[] {
  const rows = new Map<string, ChangeRow>();
  const kinds = new Map(changes.map(c => [c.target, c.kind]));
  const add = (key: string, c: ChatChange, row: Partial<ChangeRow> = {}) => {
    const r = rows.get(key);
    if (r) {
      r.parts++;
      r.collateral &&= c.collateral;
    } else rows.set(key, { target: c.target, kind: c.kind, collateral: c.collateral, parts: 0, ...row });
  };

  const had = new Map<string, string[]>();
  for (const t of before?.keys() ?? []) had.set(split(t).block, [...(had.get(split(t).block) ?? []), t]);
  const whole = (block: string, kind: ChatChange['kind']) => {
    if (!before || block === 'prose:doc') return false;
    const was = had.get(block) ?? [];
    return kind === 'new' ? !was.length : kind === 'del' && was.every(t => kinds.get(t) === 'del') && ![...kinds].some(([t, k]) => k === 'new' && split(t).block === block);
  };

  /** The element a part belongs to, when it has one. */
  const ownerOf = (c: ChatChange): string | null => {
    const { block, kind, id } = split(c.target);
    const same = (x: string) => kinds.get(`${block}#${x}`) === c.kind;
    if (kind === 'openapi') return id.includes('@') ? id.slice(0, id.indexOf('@')) : null;
    // A field name holds no dot, so the last one parts the key from its field.
    if (kind === 'redis') return id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : null;
    if (kind === 'erd') {
      const rel = /^rel:(.+?)\..+>(.+?)\./.exec(id);
      if (rel) return [rel[1]!, rel[2]!].find(same) ?? null;
      return id.includes('.') ? id.slice(0, id.indexOf('.')) : null;
    }
    // An edge goes with a step that was added or removed at either end of it.
    if (kind === 'flow' && id.startsWith('e:')) {
      const ends = id.replace(/~\d+$/, '');
      return c.kind === 'mod' ? null : ([...kinds.keys()].map(t => split(t)).find(n => n.block === block && !n.id.startsWith('e:') && same(n.id) && (ends.startsWith(`e:${n.id}-`) || ends.endsWith(`-${n.id}`)))?.id ?? null);
    }
    return null;
  };

  const loose = new Map<string, ChatChange[]>();
  const parts: [string, ChatChange][] = [];
  for (const c of changes) {
    const { block } = split(c.target);
    if (whole(block, c.kind)) {
      add(`${block}|${c.kind}`, c, { block: block.slice(block.indexOf(':') + 1) });
      continue;
    }
    const owner = ownerOf(c);
    if (owner === null) add(c.target, c);
    else {
      const t = `${block}#${owner}`;
      // Removed from an element that stays: always a line of its own, never just "changed".
      if (c.kind === 'del' && kinds.get(t) !== 'del') {
        add(c.target, c);
        continue;
      }
      if (kinds.has(t)) parts.push([t, c]);
      else loose.set(t, [...(loose.get(t) ?? []), c]);
    }
  }
  for (const [t, c] of parts) add(t, c);
  // Parts of an element that did not change itself: one is named, several count under it.
  for (const [t, cs] of loose) {
    if (cs.length === 1) add(cs[0]!.target, cs[0]!);
    else rows.set(t, { target: t, kind: 'mod', collateral: cs.every(c => c.collateral), parts: cs.length });
  }
  return [...rows.values()].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
}
