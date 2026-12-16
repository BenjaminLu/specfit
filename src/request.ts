// The example request for an operation, and the string its signature covers.
// Path parameters take their example values, the query is sorted by key and every
// part is RFC 3986 encoded, the body is the request schema's sample as compact JSON.
// The page signs with WebCrypto (`hmacHex`); tests sign the same string with
// node:crypto, and both must agree. Runs in the page and in Bun.

import { isBlock, type ApiBlock, type ApiOp, type ApiParam, type ApiSignature, type DesignDoc } from './model.ts';
import { sampleJson } from './sample.ts';

export interface ExampleRequest {
  /** The path with its parameters filled in. */
  path: string;
  /** `a=1&b=2`, sorted by key; '' when there is no query. */
  query: string;
  /** `path` plus `?query` when there is one. */
  url: string;
  /** Compact JSON of the request body; '' when there is none. */
  body: string;
}

/** encodeURIComponent plus `!'()*`, as RFC 3986 reserves them. */
export const enc3986 = (v: unknown): string =>
  encodeURIComponent(String(v)).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The OpenAPI block that holds `op`. */
export function apiOf(op: ApiOp, doc: DesignDoc): ApiBlock | undefined {
  return doc.nodes.filter(isBlock).find((b): b is ApiBlock => b.kind === 'openapi' && b.ops.some(o => o === op || (o.id === op.id && o.method === op.method && o.path === op.path)));
}

/** A parameter's example: its own, else its schema's sample. */
export function paramExample(p: ApiParam, doc: DesignDoc): unknown {
  if (p.example !== undefined) return p.example;
  return p.schema ? sampleJson(p.schema, doc).value : 1;
}

const scalar = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function exampleRequest(op: ApiOp, doc: DesignDoc): ExampleRequest {
  let path = op.path;
  for (const p of op.params.filter(p => p.in === 'path')) path = path.split(`{${p.name}}`).join(enc3986(scalar(paramExample(p, doc))));
  const query = op.params
    .filter(p => p.in === 'query')
    .map(p => [p.name, scalar(paramExample(p, doc))] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${enc3986(k)}=${enc3986(v)}`)
    .join('&');
  const body = op.bodySchema ? JSON.stringify(sampleJson(op.bodySchema, doc).value) : '';
  return { path, query, url: query ? `${path}?${query}` : path, body };
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** hex(HMAC-SHA256(secret, text)) through WebCrypto. */
export async function hmacHex(secret: string, text: string): Promise<string> {
  const te = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, te.encode(text)));
}

/** The example value of a header the signing scheme sends (X-Signature itself has none). */
export function signatureHeaderValue(sig: ApiSignature, name: string, doc: DesignDoc): string | undefined {
  const h = sig.headers.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (!h || h.name.toLowerCase() === sig.signatureHeader.toLowerCase()) return undefined;
  if (h.example !== undefined) return scalar(h.example);
  return h.schema ? scalar(sampleJson(h.schema, doc).value) : undefined;
}

/**
 * The parts `x-signature.string-to-sign` lists, joined with "\n": `method`, `path`,
 * `query`, `body-sha256` (hex SHA-256 of the body, of '' when there is none), or the
 * name of a header whose example value goes in.
 */
export async function stringToSign(op: ApiOp, doc: DesignDoc, req: ExampleRequest): Promise<string> {
  return stringToSignWith(op, doc, req, await sha256Hex(req.body));
}

/** stringToSign with the body's hex SHA-256 given, for callers that hash without WebCrypto. */
export function stringToSignWith(op: ApiOp, doc: DesignDoc, req: ExampleRequest, bodySha256: string): string {
  const sig = apiOf(op, doc)?.signature;
  if (!sig) return '';
  const parts: string[] = [];
  for (const part of sig.stringToSign) {
    const p = part.trim();
    if (p === 'method') parts.push(op.method.toUpperCase());
    else if (p === 'path') parts.push(req.path);
    else if (p === 'query') parts.push(req.query);
    else if (p === 'body-sha256') parts.push(bodySha256);
    else {
      const own = op.params.find(x => x.in === 'header' && x.name.toLowerCase() === p.toLowerCase());
      parts.push(signatureHeaderValue(sig, p, doc) ?? (own ? scalar(paramExample(own, doc)) : ''));
    }
  }
  return parts.join('\n');
}

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A full curl command: the signing headers (with `signature` as X-Signature), the operation's headers, and the body. */
export function curlOf(op: ApiOp, doc: DesignDoc, req: ExampleRequest, signature?: string): string {
  const api = apiOf(op, doc);
  const sig = op.signed === false ? undefined : api?.signature;
  const lines = [`curl -X ${op.method.toUpperCase()} ${sq((api?.server ?? 'https://api.example.com').replace(/\/$/, '') + req.url)}`];
  for (const h of sig?.headers ?? []) {
    const v = h.name.toLowerCase() === sig!.signatureHeader.toLowerCase() ? (signature ?? '<signature>') : (signatureHeaderValue(sig!, h.name, doc) ?? '');
    lines.push(`  -H ${sq(`${h.name}: ${v}`)}`);
  }
  for (const p of op.params.filter(p => p.in === 'header')) lines.push(`  -H ${sq(`${p.name}: ${scalar(paramExample(p, doc))}`)}`);
  if (req.body) lines.push(`  -H 'Content-Type: application/json'`, `  -d ${sq(req.body)}`);
  return lines.join(' \\\n');
}
