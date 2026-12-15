// OpenAPI 3.1 YAML through `yaml`. Only the parts the views and checks use:
// operations (operationId, method, path, summary, x-table, parameters, a JSON
// request body's top-level properties, responses). `x-from` marks an operation
// derived from existing code.

import { isMap, isScalar, parseDocument, type Document, type YAMLMap } from 'yaml';
import type { ApiBlock, ApiField, ApiOp, ApiParam, BlockError } from '../model.ts';

type ApiFields = Pick<ApiBlock, 'ops' | 'error' | 'fromCode'>;

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

function load(raw: string): { doc: Document.Parsed; root: Obj } | { error: BlockError } {
  const doc = parseDocument(raw, { prettyErrors: true });
  const err = doc.errors[0];
  if (err) return { error: { line: err.linePos?.[0]?.line ?? 1, message: err.message.split('\n')[0]! } };
  const root = obj(doc.toJS());
  if (!root) return { error: { line: 1, message: 'Expected an OpenAPI document (a YAML mapping)' } };
  return { doc, root };
}

function resolve(root: Obj, v: unknown): Obj | undefined {
  const o = obj(v);
  const ref = o?.['$ref'];
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return o;
  let cur: unknown = root;
  for (const key of ref.slice(2).split('/')) cur = obj(cur)?.[key.replace(/~1/g, '/').replace(/~0/g, '~')];
  return obj(cur);
}

function params(root: Obj, list: unknown): ApiParam[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap(p => {
    const o = resolve(root, p);
    if (!o || typeof o.name !== 'string') return [];
    return [{ name: o.name, in: str(o.in), type: str(resolve(root, o.schema)?.type) }];
  });
}

function body(root: Obj, requestBody: unknown): ApiField[] | null {
  const content = obj(resolve(root, requestBody)?.content);
  if (!content) return null;
  const media = obj(content['application/json']) ?? obj(Object.values(content)[0]);
  const props = obj(resolve(root, media?.schema)?.properties);
  if (!props) return [];
  return Object.entries(props).map(([name, s]) => ({ name, type: str(resolve(root, s)?.type) }));
}

export function parseOpenapi(raw: string): ApiFields {
  const loaded = load(raw);
  if ('error' in loaded) return { ops: [], error: loaded.error };
  const { root } = loaded;
  const ops: ApiOp[] = [];
  const fromCode = new Set<string>();

  for (const [path, item] of Object.entries(obj(root.paths) ?? {})) {
    const pathItem = obj(item);
    if (!pathItem) continue;
    for (const method of METHODS) {
      const op = obj(pathItem[method]);
      if (!op) continue;
      const xTable = op['x-table'];
      const id = str(op.operationId);
      ops.push({
        id,
        method: method.toUpperCase(),
        path,
        summary: str(op.summary),
        tables: Array.isArray(xTable) ? xTable.map(str) : xTable === undefined ? [] : [str(xTable)],
        params: [...params(root, pathItem.parameters), ...params(root, op.parameters)],
        body: body(root, op.requestBody),
        responses: Object.entries(obj(op.responses) ?? {})
          .filter(([code]) => /^\d{3}$/.test(code))
          .map(([code, r]) => ({ code: Number(code), desc: str(resolve(root, r)?.description) })),
      });
      if (id && op['x-from'] !== undefined) fromCode.add(id);
    }
  }
  return { ops, ...(fromCode.size ? { fromCode } : {}) };
}

/** `get /classes/{id}/seats` → `getClassesIdSeats`. */
function operationIdFor(method: string, path: string): string {
  const words = path.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return method.toLowerCase() + words.map(w => w[0]!.toUpperCase() + w.slice(1)).join('');
}

/**
 * Inserts an `operationId:` line as the first key of every operation that lacks one,
 * leaving every other byte as it was. Operations written in flow style (`{…}`) are skipped.
 */
export function addOperationIds(raw: string, taken: Set<string>): { raw: string; ids: string[] } {
  const loaded = load(raw);
  if ('error' in loaded) return { raw, ids: [] };
  const paths = loaded.doc.get('paths');
  if (!isMap(paths)) return { raw, ids: [] };

  const inserts: { at: number; text: string; id: string }[] = [];
  for (const item of paths.items) {
    const pathItem = item.value;
    if (!isMap(pathItem) || !isScalar(item.key)) continue;
    for (const pair of pathItem.items) {
      if (!isScalar(pair.key) || !METHODS.includes(String(pair.key.value))) continue;
      const op = pair.value as YAMLMap | null;
      if (!isMap(op) || op.flow || op.has('operationId')) continue;
      const first = op.items[0]?.key;
      const start = isScalar(first) ? first.range?.[0] : undefined;
      if (start === undefined) continue;
      const lineStart = raw.lastIndexOf('\n', start - 1) + 1;
      const indent = raw.slice(lineStart, start);
      if (indent.trim() !== '') continue;
      const base = operationIdFor(String(pair.key.value), String(item.key.value));
      let id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
      taken.add(id);
      inserts.push({ at: lineStart, text: `${indent}operationId: ${id}\n`, id });
    }
  }
  let out = raw;
  for (const x of [...inserts].sort((a, b) => b.at - a.at)) out = out.slice(0, x.at) + x.text + out.slice(x.at);
  return { raw: out, ids: inserts.map(x => x.id) };
}
