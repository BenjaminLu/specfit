// OpenAPI 3.1 YAML through `yaml`. Only the parts the views and checks use:
// operations (operationId, method, path, summary, x-table, parameters, the JSON
// request body, responses with their schema, example and headers), info, the first
// server, components/schemas, and the request-signing scheme the document's
// `security` names when it carries `x-signature`. Schemas stay as written ($ref
// included); src/sample.ts resolves them. `x-from` marks an operation derived from
// existing code.

import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, type Document, type YAMLMap } from 'yaml';
import type { ApiBlock, ApiField, ApiHeader, ApiOp, ApiParam, ApiResponse, ApiSignature, BlockError, JsonSchema } from '../model.ts';

type ApiFields = Pick<ApiBlock, 'ops' | 'error' | 'fromCode' | 'fromPaths' | 'title' | 'version' | 'server' | 'schemas' | 'signature'>;

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** The most aliases times nodes: `yaml` walks the document again for an alias. */
const MAX_ALIAS_WORK = 5_000_000;

/** The place of the first key used twice in one map, and what makes the aliases too many. */
function keysAndAliases(doc: Document.Parsed): { repeated: number | null; aliases: number | null } {
  let repeated: number | null = null;
  let nodes = 0;
  let aliases = 0;
  let first = 0;
  // By hand: the library's own walk copies the path to every node, the square of how deep they nest.
  const left: unknown[] = [doc.contents];
  while (left.length) {
    const n = left.pop();
    if (n) nodes++;
    if (isAlias(n)) {
      const at = n.range?.[0] ?? 0;
      first = aliases++ ? Math.min(first, at) : at;
    } else if (isMap(n)) {
      const seen = new Set<unknown>();
      for (const { key, value } of n.items) {
        left.push(key, value);
        if (!isScalar(key)) continue;
        const at = key.range?.[0] ?? 0;
        if (seen.has(key.value) && (repeated === null || at < repeated)) repeated = at;
        seen.add(key.value);
      }
    } else if (isSeq(n)) for (const item of n.items) left.push(item);
  }
  return { repeated, aliases: aliases * nodes > MAX_ALIAS_WORK ? first : null };
}

/** An error at a place, worded as `yaml` words it: the colon is where it goes on to quote the line. */
function placed(raw: string, lines: LineCounter, at: number, message: string): BlockError {
  if (at === -1) return { line: 1, message };
  const { line, col } = lines.linePos(at);
  const before = raw.slice(lines.lineStarts[line - 1], at);
  const text = raw.slice(lines.lineStarts[line - 1], lines.lineStarts[line]).replace(/[\n\r]/g, '');
  const quoted = /[^ ]/.test(text) || (line > 1 && /^ *$/.test(before));
  return { line, message: `${message} at line ${line}, column ${col}${quoted ? ':' : ''}` };
}

/** A YAML block read as a mapping; `what` names the document an error expects. */
export function load(raw: string, what = 'an OpenAPI document'): { doc: Document.Parsed; root: Obj } | { error: BlockError } {
  // A repeated key is an error, found here: `yaml` compares each key with every one before it. Only the
  // first error is put into words: `yaml` would do so for each of them, and there may be one per character.
  const lineCounter = new LineCounter();
  const doc = parseDocument(raw, { prettyErrors: false, uniqueKeys: false, lineCounter });
  const { repeated, aliases } = keysAndAliases(doc);
  const err = doc.errors[0];
  if (repeated !== null && (!err || repeated <= err.pos[0])) return { error: placed(raw, lineCounter, repeated, 'Map keys must be unique') };
  if (err) return { error: placed(raw, lineCounter, err.pos[0], err.message.split('\n')[0]!) };
  if (aliases !== null) return { error: { line: lineCounter.linePos(aliases).line, message: 'Too many YAML aliases (`*name`): write the values out, or use `$ref`' } };
  const root = obj(doc.toJS());
  if (!root) return { error: { line: 1, message: `Expected ${what} (a YAML mapping)` } };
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
      const id = str(op.operationId);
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
