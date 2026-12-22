// The `redis` block: YAML through `yaml`, read with the same guards as the OpenAPI block
// (a repeated key, an alias bomb). `actors` are the jobs and services that touch a key
// besides the API's operations; `keys` are the keys, each with its fields and who writes
// and reads it. A key or field that cannot be a target (a blank, a quote, a `#`) fails
// the block with its line, so every element on the page has an id.

import { isMap, isScalar, isSeq, type Node } from 'yaml';
import { REDIS_TYPES, type BlockError, type RedisActor, type RedisBlock, type RedisEdge, type RedisField, type RedisKey } from '../model.ts';
import { MAX_TARGET } from '../reply-targets.ts';
import { load } from './openapi.ts';

type RedisFields = Pick<RedisBlock, 'actors' | 'keys' | 'error'>;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v));

/** What a key pattern or a field name may not hold: it is part of a target, written in an HTML attribute and a marker. */
const BAD_NAME = /[\s"'<>#`\\]/u;
const MAX_NAME = 200;

class Fail extends Error {
  constructor(
    message: string,
    readonly at: Node | null | undefined,
  ) {
    super(message);
  }
}

/** The YAML node at `path` (indices into sequences, keys into maps), to put an error on its line. */
function nodeAt(root: unknown, path: (string | number)[]): Node | undefined {
  let cur = root as Node | undefined;
  for (const p of path) {
    if (isMap(cur)) cur = cur.items.find(i => isScalar(i.key) && i.key.value === p)?.value as Node | undefined;
    else if (isSeq(cur) && typeof p === 'number') cur = cur.items[p] as Node | undefined;
    else return cur;
  }
  return cur;
}

function name(v: unknown, what: string, at: () => Node | undefined, dot = true): string {
  const s = str(v);
  if (!dot && s.includes('.')) throw new Fail(`${what} "${s}" may not hold a dot: \`key.field\` names a field`, at());
  if (!s) throw new Fail(`${what} is missing`, at());
  if (s.length > MAX_NAME) throw new Fail(`${what} is longer than ${MAX_NAME} characters`, at());
  if (BAD_NAME.test(s) || s !== s.normalize('NFC')) throw new Fail(`${what} "${s}" may not hold a blank, a quote, < > # \` or \\`, at());
  return s;
}

function edges(list: unknown, at: (i: number, k?: string) => Node | undefined, what: string): RedisEdge[] {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Fail(`${what} must be a list`, at(-1));
  return list.map((e, i) => {
    const o = obj(e);
    if (!o) throw new Fail(`each of ${what} needs by and cmd`, at(i));
    const by = name(o.by, `${what}: by`, () => at(i, 'by'));
    const cmd = str(o.cmd);
    if (!cmd) throw new Fail(`${what}: cmd is missing for ${by}`, at(i));
    const field = o.field === undefined || o.field === null ? '' : name(o.field, `${what}: field`, () => at(i, 'field'), false);
    return { by, cmd, field };
  });
}

/** `id`: the block's, to check that each key's and field's target fits MAX_TARGET. */
export function parseRedis(raw: string, id = ''): RedisFields {
  if (!raw.trim()) return { actors: [], keys: [] };
  const loaded = load(raw, 'a Redis block');
  if ('error' in loaded) return { actors: [], keys: [], error: loaded.error };
  const { doc, root } = loaded;
  const tree = doc.contents;
  try {
    const actorList = root.actors ?? [];
    if (!Array.isArray(actorList)) throw new Fail('actors must be a list', nodeAt(tree, ['actors']));
    const actors: RedisActor[] = actorList.map((a, i) => {
      const o = obj(a);
      if (!o) throw new Fail('each actor needs a name', nodeAt(tree, ['actors', i]));
      const actor: RedisActor = { name: name(o.name, 'an actor name', () => nodeAt(tree, ['actors', i, 'name'])), kind: str(o.kind) === 'service' ? 'service' : 'job' };
      if (str(o.note)) actor.note = str(o.note);
      return actor;
    });
    const keyList = root.keys ?? [];
    if (!Array.isArray(keyList)) throw new Fail('keys must be a list', nodeAt(tree, ['keys']));
    const keys: RedisKey[] = keyList.map((k, i) => {
      const at = (...p: (string | number)[]) => nodeAt(tree, ['keys', i, ...p]);
      const o = obj(k);
      if (!o) throw new Fail('each key needs key and type', at());
      const key = name(o.key, 'a key', () => at('key'));
      const type = str(o.type).toLowerCase();
      if (!(REDIS_TYPES as readonly string[]).includes(type)) throw new Fail(`${key}: type must be one of ${REDIS_TYPES.join(', ')}`, at('type') ?? at());
      const fieldList = o.fields ?? [];
      if (!Array.isArray(fieldList)) throw new Fail(`${key}: fields must be a list`, at('fields'));
      const fields: RedisField[] = fieldList.map((f, j) => {
        const fo = obj(f);
        if (!fo) throw new Fail(`${key}: each field needs a name`, at('fields', j));
        return { name: name(fo.name, `${key}: a field name`, () => at('fields', j, 'name'), false), type: str(fo.type), meaning: str(fo.meaning), example: str(fo.example) };
      });
      const out: RedisKey = {
        key,
        type: type as RedisKey['type'],
        ttl: str(o.ttl),
        fields,
        writes: edges(o.writes, (j, p) => (j < 0 ? at('writes') : at('writes', j, ...(p ? [p] : []))), `${key} writes`),
        reads: edges(o.reads, (j, p) => (j < 0 ? at('reads') : at('reads', j, ...(p ? [p] : []))), `${key} reads`),
      };
      if (str(o.source)) out.source = str(o.source);
      if (str(o.invalidate)) out.invalidate = str(o.invalidate);
      return out;
    });
    const seen = new Set<string>();
    keys.forEach((k, i) => {
      if (seen.has(k.key)) throw new Fail(`the key ${k.key} is written twice`, nodeAt(tree, ['keys', i, 'key']));
      seen.add(k.key);
      const names = new Set<string>();
      k.fields.forEach((f, j) => {
        if (names.has(f.name)) throw new Fail(`${k.key}: the field ${f.name} is written twice`, nodeAt(tree, ['keys', i, 'fields', j, 'name']));
        names.add(f.name);
      });
    });
    // A target longer than a reply's longest is not found in it: the key and the field must fit.
    const fits = (el: string) => `redis:${id}#${el}`.length <= MAX_TARGET;
    keys.forEach((k, i) => {
      if (!fits(k.key)) throw new Fail(`the key ${k.key.slice(0, 40)}… is too long to be a target (redis:${id}#<key> may have at most ${MAX_TARGET} characters)`, nodeAt(tree, ['keys', i, 'key']));
      k.fields.forEach((f, j) => {
        if (!fits(`${k.key}.${f.name}`)) throw new Fail(`${k.key.slice(0, 40)}…: the field ${f.name.slice(0, 40)}… is too long to be a target (redis:${id}#<key>.<field> may have at most ${MAX_TARGET} characters)`, nodeAt(tree, ['keys', i, 'fields', j, 'name']));
      });
    });
    // `a.b` is the field b of the key a: no key may be named so.
    keys.forEach((k, i) => {
      const dot = k.key.lastIndexOf('.');
      const owner = dot > 0 ? keys.find(o => o.key === k.key.slice(0, dot)) : undefined;
      if (owner?.fields.some(f => f.name === k.key.slice(dot + 1))) throw new Fail(`the key ${k.key} reads as the field ${k.key.slice(dot + 1)} of ${owner.key}`, nodeAt(tree, ['keys', i, 'key']));
    });
    const actorNames = new Set<string>();
    actors.forEach((a, i) => {
      if (actorNames.has(a.name)) throw new Fail(`the actor ${a.name} is written twice`, nodeAt(tree, ['actors', i, 'name']));
      actorNames.add(a.name);
    });
    return { actors, keys };
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    const start = e.at?.range?.[0];
    const line = start === undefined ? 1 : raw.slice(0, start).split('\n').length;
    const error: BlockError = { line, message: e.message };
    return { actors: [], keys: [], error };
  }
}
