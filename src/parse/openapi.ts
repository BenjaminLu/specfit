// OpenAPI 3.1 YAML through `yaml`. Only the parts the views and checks use:
// operations (operationId, method, path, summary, x-table, parameters, the JSON
// request body, responses with their schema, example and headers), info, the first
// server, components/schemas, and the request-signing scheme the document's
// `security` names when it carries `x-signature`. Schemas stay as written ($ref
// included); src/sample.ts resolves them. `x-from` marks an operation derived from
// existing code.

import { isMap, isScalar, parseDocument, type Document, type YAMLMap } from 'yaml';
import { isSafeId } from './safe-id.ts';
import type { ApiBlock, ApiField, ApiHeader, ApiOp, ApiParam, ApiResponse, ApiSignature, BlockError, JsonSchema } from '../model.ts';

type ApiFields = Pick<ApiBlock, 'ops' | 'error' | 'fromCode' | 'fromPaths' | 'title' | 'version' | 'server' | 'schemas' | 'signature'>;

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
    const schema = obj(o.schema);
    const param: ApiParam = { name: o.name, in: str(o.in), type: str(resolve(root, schema)?.type) };
    if (o.required === true) param.required = true;
    if (typeof o.description === 'string') param.description = o.description;
    if (schema) param.schema = schema;
    if (o.example !== undefined) param.example = o.example;
    return [param];
  });
}

/** Path-level parameters, overridden by an operation's own of the same name and place. */
function mergeParams(pathLevel: ApiParam[], own: ApiParam[]): ApiParam[] {
  const key = (p: ApiParam) => `${p.in}:${p.name}`;
  const ownKeys = new Set(own.map(key));
  return [...pathLevel.filter(p => !ownKeys.has(key(p))), ...own];
}

function jsonMedia(root: Obj, content: unknown): Obj | undefined {
  const c = obj(content);
  if (!c) return undefined;
  return obj(c['application/json']) ?? obj(Object.values(c)[0]);
}

function body(root: Obj, requestBody: unknown): { fields: ApiField[] | null; schema?: JsonSchema } {
  const media = jsonMedia(root, resolve(root, requestBody)?.content);
  if (!media) return { fields: null };
  const schema = obj(media.schema);
  const props = obj(resolve(root, schema)?.properties);
  const fields = props ? Object.entries(props).map(([name, s]) => ({ name, type: str(resolve(root, s)?.type) })) : [];
  return schema ? { fields, schema } : { fields };
}

function headers(root: Obj, map: unknown): ApiHeader[] {
  return Object.entries(obj(map) ?? {}).flatMap(([name, h]) => {
    const o = resolve(root, h);
    return o ? [header(name, o)] : [];
  });
}

function header(name: string, o: Obj): ApiHeader {
  const h: ApiHeader = { name };
  if (typeof o.description === 'string') h.description = o.description;
  const schema = obj(o.schema);
  if (schema) h.schema = schema;
  if (o.example !== undefined) h.example = o.example;
  return h;
}

function response(root: Obj, code: string, r: unknown): ApiResponse {
  const o = resolve(root, r);
  const out: ApiResponse = { code: Number(code), desc: str(o?.description) };
  const media = jsonMedia(root, o?.content);
  const schema = obj(media?.schema);
  if (schema) out.schema = schema;
  if (media?.example !== undefined) out.example = media.example;
  const hs = headers(root, o?.headers);
  if (hs.length) out.headers = hs;
  return out;
}

/** The first scheme in `security` that describes its signature with `x-signature`. */
function signature(root: Obj): ApiSignature | undefined {
  const schemes = obj(obj(root.components)?.securitySchemes) ?? {};
  const named = Array.isArray(root.security) ? root.security.flatMap(r => Object.keys(obj(r) ?? {})) : [];
  for (const scheme of named) {
    const def = resolve(root, schemes[scheme]);
    const x = obj(def?.['x-signature']);
    if (!x) continue;
    const sig: ApiSignature = {
      scheme,
      signatureHeader: str(def?.name) || 'X-Signature',
      algorithm: str(x.algorithm),
      encoding: str(x.encoding),
      headers: (Array.isArray(x.headers) ? x.headers : []).flatMap(h => {
        const o = obj(h);
        return o && typeof o.name === 'string' ? [header(o.name, o)] : [];
      }),
      stringToSign: Array.isArray(x['string-to-sign']) ? x['string-to-sign'].map(str) : [],
      errors: Object.entries(obj(x.errors) ?? {}).map(([code, message]) => ({ code, message: str(message) })),
    };
    if (typeof x['window-seconds'] === 'number') sig.windowSeconds = x['window-seconds'];
    if (x['example-secret'] !== undefined) sig.exampleSecret = str(x['example-secret']);
    return sig;
  }
  return undefined;
}

export function parseOpenapi(raw: string): ApiFields {
  const loaded = load(raw);
  if ('error' in loaded) return { ops: [], error: loaded.error };
  const { root } = loaded;
  const ops: ApiOp[] = [];
  const fromCode = new Set<string>();
  const fromPaths = new Map<string, string>();
  const sig = signature(root);

  for (const [path, item] of Object.entries(obj(root.paths) ?? {})) {
    const pathItem = obj(item);
    if (!pathItem) continue;
    for (const method of METHODS) {
      const op = obj(pathItem[method]);
      if (!op) continue;
      const xTable = op['x-table'];
      // An operationId that is not a safe id is taken as missing.
      const id = ((v: string) => (isSafeId(v) ? v : ''))(str(op.operationId));
      const b = body(root, op.requestBody);
      const entry: ApiOp = {
        id,
        method: method.toUpperCase(),
        path,
        summary: str(op.summary),
        tables: Array.isArray(xTable) ? xTable.map(str) : xTable === undefined ? [] : [str(xTable)],
        params: mergeParams(params(root, pathItem.parameters), params(root, op.parameters)),
        body: b.fields,
        responses: Object.entries(obj(op.responses) ?? {})
          .filter(([code]) => /^\d{3}$/.test(code))
          .map(([code, r]) => response(root, code, r)),
      };
      if (b.schema) entry.bodySchema = b.schema;
      if (sig) entry.signed = !(Array.isArray(op.security) && op.security.length === 0);
      ops.push(entry);
      if (id && op['x-from'] !== undefined) {
        fromCode.add(id);
        fromPaths.set(id, typeof op['x-from'] === 'string' ? op['x-from'].trim() : '');
      }
    }
  }
  const info = obj(root.info);
  const out: ApiFields = { ops };
  if (fromCode.size) {
    out.fromCode = fromCode;
    out.fromPaths = fromPaths;
  }
  if (typeof info?.title === 'string') out.title = info.title;
  if (info?.version !== undefined) out.version = str(info.version);
  const server = Array.isArray(root.servers) ? obj(root.servers[0])?.url : undefined;
  if (typeof server === 'string') out.server = server;
  const schemas = obj(obj(root.components)?.schemas);
  if (schemas) out.schemas = Object.fromEntries(Object.entries(schemas).flatMap(([k, v]) => (obj(v) ? [[k, obj(v)!]] : [])));
  if (sig) out.signature = sig;
  return out;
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
