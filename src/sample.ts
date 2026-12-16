// Example JSON from an OpenAPI schema, deterministic: the same schema always gives
// the same value and the same lines. A value comes from the schema's `example`, else
// its first `enum` value, else its `format`, else its `type`. `$ref` resolves against
// components/schemas; an array shows one item. Each line carries a note (type,
// required, foreign key) that is not part of the JSON. Runs in the page and in Bun.

import { isBlock, type ApiBlock, type DesignDoc, type ErdBlock, type JsonSchema } from './model.ts';

export interface SampleLine {
  /** One line of the JSON text, indented by two spaces per level. */
  code: string;
  /** Type, required and foreign key, e.g. `integer · → classes.id`; '' when there is nothing to say. */
  note: string;
}

export interface Sample {
  value: unknown;
  lines: SampleLine[];
}

export interface SampleOptions {
  /** Word shown for a required field (the page passes its own language); omitted, required is not shown. */
  requiredLabel?: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const isPlain = (v: unknown): v is Obj => obj(v) !== undefined;

const FORMAT: Record<string, string> = {
  'date-time': '2026-12-16T10:00:00+08:00',
  date: '2026-12-16',
  time: '10:00:00',
  email: 'user@example.com',
  uuid: '00000000-0000-4000-8000-000000000000',
  uri: 'https://example.com',
  url: 'https://example.com',
  hostname: 'example.com',
  ipv4: '192.0.2.1',
};

const apiBlocks = (doc: DesignDoc): ApiBlock[] => doc.nodes.filter(isBlock).filter((b): b is ApiBlock => b.kind === 'openapi' && !b.error);
const erdBlocks = (doc: DesignDoc): ErdBlock[] => doc.nodes.filter(isBlock).filter((b): b is ErdBlock => b.kind === 'erd' && !b.error);

/** `#/components/schemas/Name` → `Name`. */
export const refName = (s: unknown): string | undefined => {
  const ref = obj(s)?.$ref;
  return typeof ref === 'string' ? /^#\/components\/schemas\/(.+)$/.exec(ref)?.[1]?.replace(/~1/g, '/').replace(/~0/g, '~') : undefined;
};

/** The schema `s` points at (following `$ref` chains), or `s` itself. */
export function deref(s: JsonSchema | undefined, doc: DesignDoc): JsonSchema | undefined {
  let cur = s;
  for (let hops = 0; cur && hops < 16; hops++) {
    const name = refName(cur);
    if (name === undefined) return cur;
    cur = apiBlocks(doc).find(a => a.schemas?.[name])?.schemas?.[name];
  }
  return cur;
}

/** The schema `s` is, or holds as array items, when that is a named component. */
export function schemaNameOf(s: JsonSchema | undefined): string | undefined {
  return refName(s) ?? (obj(s)?.type === 'array' ? refName(obj(s)?.items) : undefined);
}

function typeOf(s: Obj): string {
  const t = s.type;
  if (Array.isArray(t)) return String(t.find(x => x !== 'null') ?? t[0] ?? '');
  if (typeof t === 'string') return t;
  if (s.properties) return 'object';
  if (s.items) return 'array';
  return '';
}

/** The first `oneOf`/`anyOf` branch, and `allOf` merged into one object schema. */
function flatten(s: JsonSchema, doc: DesignDoc): Obj {
  const r = deref(s, doc) ?? {};
  const one = (Array.isArray(r.oneOf) && r.oneOf[0]) || (Array.isArray(r.anyOf) && r.anyOf[0]);
  if (one && obj(one)) return { ...flatten(obj(one)!, doc), ...withoutKeys(r, ['oneOf', 'anyOf']) };
  if (Array.isArray(r.allOf)) {
    const parts = r.allOf.map(p => flatten(obj(p) ?? {}, doc));
    const merged: Obj = { type: 'object', properties: {}, required: [] };
    for (const p of [...parts, withoutKeys(r, ['allOf'])]) {
      Object.assign(merged.properties as Obj, obj(p.properties) ?? {});
      (merged.required as unknown[]).push(...(Array.isArray(p.required) ? p.required : []));
      for (const [k, v] of Object.entries(p)) if (k !== 'properties' && k !== 'required') merged[k] = v;
    }
    return merged;
  }
  return r;
}

const withoutKeys = (o: Obj, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

function valueOf(s: JsonSchema | undefined, doc: DesignDoc, seen: string[]): unknown {
  if (!s) return null;
  const name = refName(s);
  if (name !== undefined && seen.includes(name)) return {};
  const inner = name !== undefined ? [...seen, name] : seen;
  const r = flatten(s, doc);
  if (r.example !== undefined) return r.example;
  if (Array.isArray(r.examples) && r.examples.length) return r.examples[0];
  if (Array.isArray(r.enum) && r.enum.length) return r.enum[0];
  if (r.const !== undefined) return r.const;
  const format = typeof r.format === 'string' ? FORMAT[r.format] : undefined;
  if (format !== undefined) return format;
  switch (typeOf(r)) {
    case 'integer':
    case 'number':
      return 1;
    case 'boolean':
      return true;
    case 'string':
      return 'string';
    case 'null':
      return null;
    case 'array':
      return [valueOf(obj(r.items), doc, inner)];
    case 'object': {
      const out: Obj = {};
      for (const [k, p] of Object.entries(obj(r.properties) ?? {})) out[k] = valueOf(obj(p), doc, inner);
      return out;
    }
    default:
      return null;
  }
}

/** `integer`, `string(email)`, `beginner | advanced`. */
export function typeText(s: JsonSchema | undefined, doc: DesignDoc): string {
  if (!s) return '';
  const name = schemaNameOf(s);
  const r = flatten(s, doc);
  if (Array.isArray(r.enum)) return r.enum.map(String).join(' | ');
  const t = typeOf(r);
  if (t === 'array') return name ? `array of ${name}` : 'array';
  if (name && t === 'object') return name;
  return t + (typeof r.format === 'string' ? `(${r.format})` : '');
}

/** `classes.id` when the schema's `x-table` names an ER table whose field `field` is a foreign key. */
function foreignKey(table: unknown, field: string, doc: DesignDoc): string | undefined {
  if (typeof table !== 'string') return undefined;
  for (const e of erdBlocks(doc)) {
    const fk = e.tables.find(t => t.id === table)?.fields.find(f => f.name === field)?.fk;
    if (fk) return fk;
  }
  return undefined;
}

export function sampleJson(schema: JsonSchema | undefined, doc: DesignDoc, override?: unknown, opts: SampleOptions = {}): Sample {
  let value = valueOf(schema, doc, []);
  if (override !== undefined) value = isPlain(override) && isPlain(value) ? { ...value, ...override } : override;
  const lines: SampleLine[] = [];

  const emit = (v: unknown, s: JsonSchema | undefined, indent: string, key: string | undefined, last: boolean, note: string) => {
    const head = indent + (key === undefined ? '' : `${JSON.stringify(key)}: `);
    const comma = last ? '' : ',';
    const r = s ? flatten(s, doc) : {};
    if (Array.isArray(v) && v.length) {
      lines.push({ code: `${head}[`, note });
      const items = obj(r.items);
      v.forEach((x, i) => emit(x, items, `${indent}  `, undefined, i === v.length - 1, ''));
      lines.push({ code: `${indent}]${comma}`, note: '' });
    } else if (isPlain(v) && Object.keys(v).length) {
      lines.push({ code: `${head}{`, note });
      const props = obj(r.properties) ?? {};
      const required = new Set(Array.isArray(r.required) ? r.required.map(String) : []);
      const keys = Object.keys(v);
      keys.forEach((k, i) => {
        const p = obj(props[k]);
        const fk = foreignKey(r['x-table'], k, doc);
        const parts = [typeText(p, doc), opts.requiredLabel && required.has(k) ? opts.requiredLabel : '', fk ? `→ ${fk}` : ''];
        emit(v[k], p, `${indent}  `, k, i === keys.length - 1, parts.filter(Boolean).join(' · '));
      });
      lines.push({ code: `${indent}}${comma}`, note: '' });
    } else {
      lines.push({ code: `${head}${JSON.stringify(v) ?? 'null'}${comma}`, note });
    }
  };

  emit(value, schema, '', undefined, true, schema && typeOf(flatten(schema, doc)) === 'array' ? typeText(schema, doc) : '');
  return { value, lines };
}
