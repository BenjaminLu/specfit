// Cross-view consistency checks (red "!" marks) and the links between views.

import { isBlock, type ApiBlock, type Block, type DesignDoc, type ErdBlock, type RedisBlock, type SeqItem } from './model.ts';
import { PROSE_BLOCK_ID, targetOf } from './ids.ts';
import { deref, schemaNameOf } from './sample.ts';

export interface Issue {
  target: string;
  key: string;
  message: { en: string; zhTW: string };
  /** Set on a placeholder issue: the view that should gain the missing element. */
  placeholderFor?: string;
}

const blocks = (doc: DesignDoc): Block[] => doc.nodes.filter(isBlock).filter(b => !b.error);

function msgsOf(items: SeqItem[]): Extract<SeqItem, { type: 'msg' }>[] {
  return items.flatMap(it => (it.type === 'msg' ? [it] : it.branches.flatMap(b => msgsOf(b.items))));
}

/** `METHOD path`, method upper-cased, path as written. */
export function apiKey(s: string): string {
  const m = /^\s*(\S+)\s+(\S+)\s*$/.exec(s);
  return m ? `${m[1]!.toUpperCase()} ${m[2]}` : s.trim();
}

interface ApiUse {
  target: string;
  key: string;
}

function apiUses(doc: DesignDoc): ApiUse[] {
  const out: ApiUse[] = [];
  for (const b of blocks(doc)) {
    if (b.kind === 'sequence') {
      for (const m of msgsOf(b.items)) if (m.api && m.id) out.push({ target: targetOf('sequence', b.id, m.id), key: apiKey(m.api) });
    } else if (b.kind === 'flow') {
      for (const n of b.nodes) if (n.api) out.push({ target: targetOf('flow', b.id, n.id), key: apiKey(n.api) });
    }
  }
  return out;
}

/** The names in a path's `{name}`s, as /\{([^}]+)\}/g finds them, in one pass. */
export function pathParams(path: string): string[] {
  const out: string[] = [];
  for (let i = path.indexOf('{'); i >= 0; ) {
    const j = path.indexOf('}', i + 1);
    if (j < 0) break;
    if (j > i + 1) {
      out.push(path.slice(i + 1, j));
      i = path.indexOf('{', j + 1);
    } else i = path.indexOf('{', i + 1);
  }
  return out;
}

/**
 * What keeps a view from being drawn, one JSON object each, for an agent: a block that does not parse
 * (checkDoc leaves those out), and an API view that is empty although steps call an API.
 */
export function undrawn(doc: DesignDoc): string[] {
  const all = doc.nodes.filter(isBlock);
  const out = all.flatMap(b => (b.error ? [JSON.stringify({ block: `${b.kind}:${b.id}`, line: b.error.line, error: b.error.message })] : []));
  const calls = [...new Set(apiUses(doc).map(u => u.key))];
  if (calls.length && !all.some(b => b.kind === 'openapi')) out.push(JSON.stringify({ view: 'API', error: 'there is no openapi block, so the API view is empty', calls }));
  return out;
}

/** What an agent is told to do about them. */
export const UNDRAWN_TEXT =
  'These parts of the design cannot be drawn. Fix every one before you finish, also when the message is about something else: rewrite the block in the language of its kind and keep what it says. When one needs a fact you do not have, leave it and say which and why:';

export function checkDoc(doc: DesignDoc): Issue[] {
  const issues: Issue[] = [];
  const ok = blocks(doc);
  const apis = ok.filter((b): b is ApiBlock => b.kind === 'openapi');
  const erds = ok.filter((b): b is ErdBlock => b.kind === 'erd');

  // API usage must exist in the OpenAPI view.
  if (apis.length) {
    const defined = new Set(apis.flatMap(a => a.ops.map(o => apiKey(`${o.method} ${o.path}`))));
    const placeholders = new Set<string>();
    for (const use of apiUses(doc)) {
      if (defined.has(use.key)) continue;
      issues.push({
        target: use.target,
        key: use.key,
        message: { en: `API view has no ${use.key}`, zhTW: `API 檢視裡沒有 ${use.key}` },
      });
      if (!placeholders.has(use.key)) {
        placeholders.add(use.key);
        // `missing:<METHOD>:<path>`: one token, as every target is (a path has no spaces).
        const [method, path] = use.key.split(' ');
        issues.push({
          target: targetOf('openapi', apis[0]!.id, `missing:${method}:${path}`),
          key: use.key,
          message: { en: `API view has no ${use.key}`, zhTW: `API 檢視裡沒有 ${use.key}` },
          placeholderFor: `openapi:${apis[0]!.id}`,
        });
      }
    }
  }

  // x-table must name a table in the ERD.
  if (erds.length) {
    const tables = new Set(erds.flatMap(e => e.tables.map(t => t.id)));
    for (const a of apis) {
      for (const op of a.ops) {
        for (const t of op.tables) {
          if (tables.has(t)) continue;
          issues.push({
            target: targetOf('openapi', a.id, op.id),
            key: `x-table ${t}`,
            message: { en: `ERD has no table ${t}`, zhTW: `ERD 裡沒有資料表 ${t}` },
          });
        }
      }
    }
  }

  // A 2xx response other than 204 must say what it returns.
  for (const a of apis) {
    for (const op of a.ops) {
      for (const r of op.responses) {
        if (r.code < 200 || r.code > 299 || r.code === 204 || r.schema || !op.id) continue;
        issues.push({
          target: targetOf('openapi', a.id, `${op.id}@${r.code}`),
          key: 'response without schema',
          message: { en: `Response ${r.code} has a description but no schema`, zhTW: `回應 ${r.code} 只有描述，沒有 schema` },
        });
      }
    }
  }

  // A schema with x-table: every field must exist in that ER table. The issue sits on each response that returns it.
  if (erds.length) {
    for (const a of apis) {
      for (const [name, schema] of Object.entries(a.schemas ?? {})) {
        const tableName = schema['x-table'];
        const table = erds.flatMap(e => e.tables).find(t => t.id === tableName);
        if (!table) continue;
        const props = Object.keys((deref(schema, doc)?.properties as Record<string, unknown> | undefined) ?? {});
        for (const field of props.filter(f => !table.fields.some(x => x.name === f))) {
          for (const op of a.ops) {
            for (const r of op.responses) {
              if (!op.id || schemaNameOf(r.schema) !== name) continue;
              issues.push({
                target: targetOf('openapi', a.id, `${op.id}@${r.code}`),
                key: `${name}.${field}`,
                message: {
                  en: `The response has ${field}; ER table ${table.id} has no such field`,
                  zhTW: `回應有 ${field}，ER 的 ${table.id} 沒有這個欄位`,
                },
              });
            }
          }
        }
      }
    }
  }

  // Every {name} in a path needs a path parameter of that name.
  for (const a of apis) {
    for (const op of a.ops) {
      if (!op.id) continue;
      for (const name of pathParams(op.path)) {
        if (op.params.some(p => p.in === 'path' && p.name === name)) continue;
        issues.push({
          target: targetOf('openapi', a.id, op.id),
          key: `${apiKey(`${op.method} ${op.path}`)} {${name}}`,
          message: { en: `The path has {${name}} but no path parameter declares it`, zhTW: `path 裡有 {${name}}，參數沒有宣告它` },
        });
      }
    }
  }

  // Relation endpoints must exist and agree on type.
  for (const e of erds) {
    // `t.a,b` is a composite endpoint: every listed field must exist on the table.
    const fieldsOf = (ref: string) => {
      const dot = ref.indexOf('.');
      const table = e.tables.find(t => t.id === ref.slice(0, dot));
      return ref
        .slice(dot + 1)
        .split(',')
        .map(n => table?.fields.find(f => f.name === n.trim()));
    };
    for (const r of e.rels) {
      const from = fieldsOf(r.from);
      const to = fieldsOf(r.to);
      const target = targetOf('erd', e.id, r.id);
      const missing = from.includes(undefined) ? r.from : to.includes(undefined) ? r.to : '';
      if (missing) {
        issues.push({
          target,
          key: `missing ${missing}`,
          message: { en: `Relation endpoint ${missing} does not exist`, zhTW: `關聯的端點 ${missing} 不存在` },
        });
      } else if (from.length === to.length) {
        const bad = from.findIndex((f, i) => f!.type !== to[i]!.type);
        if (bad >= 0) {
          const [f, t] = [from[bad]!, to[bad]!];
          issues.push({
            target,
            key: `type ${f.type} vs ${t.type}`,
            message: {
              en: `Relation joins ${f.name} (${f.type}) to ${t.name} (${t.type})`,
              zhTW: `關聯連到的兩個欄位型別不同：${f.name}（${f.type}）與 ${t.name}（${t.type}）`,
            },
          });
        }
      }
    }
  }

  // Redis: who writes or reads a key is an operation or an actor; a field an edge names is the key's; a source is in the ERD.
  const opNames = new Set(apis.flatMap(a => a.ops.map(o => o.id).filter(Boolean)));
  for (const r of ok.filter((b): b is RedisBlock => b.kind === 'redis')) {
    const actors = new Set(r.actors.map(a => a.name));
    for (const k of r.keys) {
      const target = targetOf('redis', r.id, k.key);
      const seen = new Set<string>();
      const add = (key: string, en: string, zhTW: string) => {
        if (seen.has(key)) return;
        seen.add(key);
        issues.push({ target, key, message: { en, zhTW } });
      };
      for (const e of [...k.writes, ...k.reads]) {
        if (!opNames.has(e.by) && !actors.has(e.by)) add(`by ${e.by}`, `${e.by} is not an operation in the API view, nor an actor of this block`, `${e.by} 不是 API 裡的 operation，也不是這個區塊宣告的 actor`);
        if (e.field && !k.fields.some(f => f.name === e.field)) add(`field ${e.field}`, `${e.by} touches ${e.field}; the key has no such field`, `${e.by} 動到 ${e.field}，這個 key 沒有這個欄位`);
      }
      if (k.source && erds.length) {
        const dot = k.source.indexOf('.');
        const table = dot < 0 ? k.source : k.source.slice(0, dot);
        const column = dot < 0 ? '' : k.source.slice(dot + 1);
        const t = erds.flatMap(e => e.tables).find(x => x.id === table);
        if (!t) add(`source ${k.source}`, `ERD has no table ${table}`, `ERD 裡沒有資料表 ${table}`);
        else if (column && !t.fields.some(f => f.name === column)) add(`source ${k.source}`, `ER table ${table} has no field ${column}`, `ER 的 ${table} 沒有欄位 ${column}`);
      }
    }
  }

  // Duplicate ids the parser lets through.
  const opIds = new Set<string>();
  for (const a of apis) {
    for (const op of a.ops) {
      if (!op.id) continue;
      if (opIds.has(op.id)) {
        issues.push({
          target: targetOf('openapi', a.id, op.id),
          key: `duplicate id ${op.id}`,
          message: { en: `Duplicate id ${op.id}`, zhTW: `id ${op.id} 重複` },
        });
      }
      opIds.add(op.id);
    }
  }
  const proseIds = new Set<string>();
  for (const n of doc.nodes) {
    if (isBlock(n) || !n.id) continue;
    if (proseIds.has(n.id)) {
      issues.push({
        target: targetOf('prose', PROSE_BLOCK_ID, n.id),
        key: `duplicate id ${n.id}`,
        message: { en: `Duplicate id ${n.id}`, zhTW: `id ${n.id} 重複` },
      });
    }
    proseIds.add(n.id);
  }

  return issues;
}

/** Targets in other views that share an API operation or a table with `target`. */
export function relatedOf(doc: DesignDoc, target: string): string[] {
  const ok = blocks(doc);
  const uses = apiUses(doc);
  const ops = ok.filter((b): b is ApiBlock => b.kind === 'openapi').flatMap(a => a.ops.filter(o => o.id).map(o => ({ block: a.id, op: o, target: targetOf('openapi', a.id, o.id), key: apiKey(`${o.method} ${o.path}`) })));
  const tableTarget = (t: string) => ok.filter((b): b is ErdBlock => b.kind === 'erd').filter(e => e.tables.some(x => x.id === t)).map(e => targetOf('erd', e.id, t));

  const redisKeys = ok.filter((b): b is RedisBlock => b.kind === 'redis').flatMap(r => r.keys.map(k => ({ k, target: targetOf('redis', r.id, k.key), table: k.source?.split('.')[0] ?? '', by: new Set([...k.writes, ...k.reads].map(e => e.by)) })));

  const hash = target.indexOf('#');
  const head = hash < 0 ? target : target.slice(0, hash);
  if (head.startsWith('redis:')) {
    const out = new Set<string>();
    // The key itself, or else the longest key whose field it names: `cache.v2` is a field of `cache`, but not when `cache.v2` is a key.
    const self = redisKeys.find(x => x.target === target) ?? redisKeys.filter(x => target.startsWith(`${x.target}.`)).sort((a, b) => b.target.length - a.target.length)[0];
    if (!self) return [];
    for (const o of ops) if (self.by.has(o.op.id)) out.add(o.target);
    if (self.table) tableTarget(self.table).forEach(x => out.add(x));
    out.delete(target);
    return [...out];
  }
  const el = (hash < 0 ? '' : target.slice(hash + 1)).split('@')[0]!;
  const selfTarget = hash < 0 ? target : `${head}#${el}`;

  const out = new Set<string>();
  const addOp = (o: (typeof ops)[number], full: boolean) => {
    out.add(o.target);
    if (!full) {
      for (const t of o.op.tables) tableTarget(t).forEach(x => out.add(x));
      return;
    }
    for (const u of uses) if (u.key === o.key) out.add(u.target);
    for (const t of o.op.tables) tableTarget(t).forEach(x => out.add(x));
  };

  if (head.startsWith('openapi:')) {
    for (const o of ops) if (o.target === selfTarget) addOp(o, true);
    for (const x of redisKeys) if (x.by.has(el)) out.add(x.target);
  } else if (head.startsWith('sequence:') || head.startsWith('flow:')) {
    const use = uses.find(u => u.target === selfTarget);
    if (use) for (const o of ops) if (o.key === use.key) addOp(o, false);
  } else if (head.startsWith('erd:')) {
    for (const o of ops) if (o.op.tables.includes(el)) out.add(o.target);
    const table = el.split('.')[0]!;
    for (const x of redisKeys) if (x.table === table) out.add(x.target);
  }
  out.delete(selfTarget);
  out.delete(target);
  return [...out];
}
