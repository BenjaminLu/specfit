// DBML through @dbml/core. Tables keep their order; a relation's `from` is its
// many side (the foreign key), so `Ref: bookings.class_id > classes.id` becomes
// `rel:bookings.class_id>classes.id`. A table or field whose note starts with
// `from:` was derived from existing code.

import { releaseHeld } from './dbml-hold.ts';
import { Parser } from '@dbml/core';
import type { BlockError, ErdBlock, ErdField, ErdRel, ErdTable } from '../model.ts';

releaseHeld();

type ErdFields = Pick<ErdBlock, 'tables' | 'rels' | 'error' | 'fromCode' | 'fromPaths'>;

interface DbmlEndpoint {
  tableName: string;
  fieldNames: string[];
  relation: '1' | '*';
}

interface DbmlField {
  name: string;
  type: { type_name: string };
  pk?: boolean;
  note?: string | null;
  dbdefault?: { value: unknown };
}

interface DbmlSchema {
  tables: { name: string; note?: string | null; fields: DbmlField[] }[];
  enums: { name: string; values: { name: string }[] }[];
  refs: { endpoints: DbmlEndpoint[] }[];
}

const isFrom = (note: string | null | undefined) => typeof note === 'string' && note.trim().startsWith('from:');
/** The path a `from:` note names ('' when none). */
const fromPath = (note: string | null | undefined) => (note ?? '').trim().slice('from:'.length).trim();

/** @dbml/core may print while it parses; keep that out of Specfit's output. */
function quietly<T>(fn: () => T): T {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try {
    return fn();
  } finally {
    Object.assign(console, saved);
  }
}

function toError(e: unknown): BlockError {
  const diag = (e as { diags?: { message?: string; location?: { start?: { line?: number } } }[] })?.diags?.[0];
  const message = diag?.message ?? (e instanceof Error ? e.message : String(e));
  return { line: diag?.location?.start?.line ?? 1, message };
}

/** What is handed to @dbml/core at most: its time grows with the square of the relations, and faster than the text. */
const MAX_REFS = 500;
const MAX_ERD = 100 * 1024;

/** Why the block is too big to read, or null. */
function tooBig(raw: string): BlockError | null {
  if (raw.length > MAX_ERD) return { line: 1, message: `This ER diagram is longer than ${MAX_ERD / 1024} KB; split it into several` };
  let n = 0;
  for (const m of raw.matchAll(/\bref\b[^\n:{]{0,200}[:{]/gi)) {
    if (++n > MAX_REFS) return { line: raw.slice(0, m.index).split('\n').length, message: `This ER diagram has more than ${MAX_REFS} relations; split it into several` };
  }
  return null;
}

export function parseDbml(raw: string): ErdFields {
  // Mermaid's own ER syntax: @dbml/core only says that it did not expect an "e".
  const mermaid = raw.split('\n').findIndex(l => l.trim() && !l.trim().startsWith('%%'));
  if (/^\s*erDiagram\b/.test(raw.split('\n')[mermaid] ?? '')) {
    return { tables: [], rels: [], error: { line: mermaid + 1, message: 'This is a Mermaid erDiagram; an erd block is written in DBML (Table name { field type })' } };
  }
  const big = tooBig(raw);
  if (big) return { tables: [], rels: [], error: big };
  let schemas: DbmlSchema[];
  try {
    schemas = quietly(() => Parser.parse(raw, 'dbml') as unknown as { schemas: DbmlSchema[] }).schemas;
  } catch (e) {
    return { tables: [], rels: [], error: toError(e) };
  }

  const tables: ErdTable[] = [];
  const rels: ErdRel[] = [];
  const fromCode = new Set<string>();
  const fromPaths = new Map<string, string>();
  const fks = new Map<string, string>();

  for (const schema of schemas) {
    for (const ref of schema.refs) {
      const [a, b] = ref.endpoints as [DbmlEndpoint, DbmlEndpoint];
      const [many, one] = b.relation === '*' && a.relation !== '*' ? [b, a] : [a, b];
      const from = `${many.tableName}.${many.fieldNames.join(',')}`;
      const to = `${one.tableName}.${one.fieldNames.join(',')}`;
      rels.push({ id: `rel:${from}>${to}`, from, to });
      if (many.fieldNames.length === 1 && !(a.relation === '*' && b.relation === '*')) fks.set(from, to);
    }
  }

  for (const schema of schemas) {
    const enums = new Map(schema.enums.map(e => [e.name, e.values.map(v => v.name)]));
    for (const t of schema.tables) {
      if (isFrom(t.note)) {
        fromCode.add(t.name);
        fromPaths.set(t.name, fromPath(t.note));
      }
      const fields = t.fields.map(f => {
        const field: ErdField = { name: f.name, type: f.type.type_name };
        if (f.pk) field.pk = true;
        const fk = fks.get(`${t.name}.${f.name}`);
        if (fk) field.fk = fk;
        const values = enums.get(f.type.type_name);
        if (values) field.enumValues = values;
        if (f.dbdefault) field.default = String(f.dbdefault.value);
        if (isFrom(f.note)) {
          fromCode.add(`${t.name}.${f.name}`);
          fromPaths.set(`${t.name}.${f.name}`, fromPath(f.note));
        }
        return field;
      });
      tables.push({ id: t.name, fields });
    }
  }

  return { tables, rels, ...(fromCode.size ? { fromCode, fromPaths } : {}) };
}
