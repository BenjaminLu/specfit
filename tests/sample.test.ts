import { describe, expect, test } from 'bun:test';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDoc } from '../src/parse/doc.ts';
import { sampleJson } from '../src/sample.ts';
import { curlOf, exampleRequest, stringToSign } from '../src/request.ts';
import type { ApiBlock, DesignDoc, JsonSchema } from '../src/model.ts';

const md = readFileSync(join(import.meta.dir, '../fixtures/coffee/design.md'), 'utf8');
const doc = parseDoc(md);
const api = doc.nodes.find((n): n is ApiBlock => 'kind' in n && n.kind === 'openapi')!;
const op = (id: string) => api.ops.find(o => o.id === id)!;
const text = (s: { lines: { code: string }[] }) => s.lines.map(l => l.code).join('\n');

describe('sampleJson', () => {
  test('is deterministic: same schema → same text twice', () => {
    const s = { $ref: '#/components/schemas/Booking' };
    expect(text(sampleJson(s, doc))).toBe(text(sampleJson(s, doc)));
    expect(sampleJson(s, doc).value).toEqual(sampleJson(s, doc).value);
  });

  test('example beats enum beats format beats type', () => {
    const v = (s: JsonSchema) => sampleJson(s, doc).value;
    expect(v({ type: 'string', format: 'email', enum: ['a@b.c'], example: 'x@y.z' })).toBe('x@y.z');
    expect(v({ type: 'string', format: 'email', enum: ['a@b.c'] })).toBe('a@b.c');
    expect(v({ type: 'string', format: 'email' })).toBe('user@example.com');
    expect(v({ type: 'string', format: 'date-time' })).toBe('2026-12-16T10:00:00+08:00');
    expect(v({ type: 'string' })).toBe('string');
    expect(v({ type: 'integer' })).toBe(1);
    expect(v({ type: 'boolean' })).toBe(true);
  });

  test('$ref resolves, an array shows one item, and the text is the value as JSON', () => {
    const s = sampleJson(op('getClasses').responses[0]!.schema, doc);
    expect(s.value).toEqual([{ id: 12, title: '手沖入門', starts_at: '2026-12-20T14:00:00+08:00', seats: 8 }]);
    expect(JSON.parse(text(s))).toEqual(s.value);
    expect(s.lines[0]).toEqual({ code: '[', note: 'array of Class' });
  });

  test('notes name the type and the foreign key from the ER table; required only when asked', () => {
    const s = sampleJson(op('postBookings').responses[0]!.schema, doc);
    expect(s.lines.find(l => l.code.includes('"class_id"'))?.note).toBe('integer · → classes.id');
    expect(s.lines.find(l => l.code.includes('"email"'))?.note).toBe('string(email)');
    const body = sampleJson(op('postBookings').bodySchema, doc, undefined, { requiredLabel: 'required' });
    expect(body.lines.find(l => l.code.includes('"class_id"'))?.note).toBe('integer · required · → classes.id');
  });

  test("a response's example overrides field values", () => {
    const r = op('postBookings').responses.find(x => x.code === 400)!;
    expect(sampleJson(r.schema, doc, r.example).value).toEqual({ code: 'invalid_request', message: 'email 格式不正確' });
  });

  test('a schema that refers to itself stops', () => {
    const self = md.replace('    Error:\n', "    Node:\n      type: object\n      properties:\n        child: { $ref: '#/components/schemas/Node' }\n    Error:\n");
    const d: DesignDoc = parseDoc(self);
    expect(sampleJson({ $ref: '#/components/schemas/Node' }, d).value).toEqual({ child: {} });
  });
});

describe('exampleRequest and stringToSign', () => {
  test('the query is sorted, encoded and filled from examples and enums', () => {
    const r = exampleRequest(op('getClasses'), doc);
    expect(r).toEqual({ path: '/classes', query: 'from=2026-12-20&level=beginner&limit=20', url: '/classes?from=2026-12-20&level=beginner&limit=20', body: '' });
  });

  test('path parameters take their example, RFC 3986 encoded', () => {
    const d = parseDoc(md.replace('  /bookings:\n', "  /classes/{id}:\n    get:\n      operationId: getClass\n      parameters:\n        - { name: id, in: path, required: true, schema: { type: string }, example: \"a b(c)\" }\n      responses:\n        '204': { description: ok }\n  /bookings:\n"));
    const a = d.nodes.find((n): n is ApiBlock => 'kind' in n && n.kind === 'openapi')!;
    expect(exampleRequest(a.ops.find(o => o.id === 'getClass')!, d).path).toBe('/classes/a%20b%28c%29');
  });

  test('the string to sign follows x-signature and node:crypto agrees on the signature', async () => {
    const o = op('postBookings');
    const req = exampleRequest(o, doc);
    expect(JSON.parse(req.body)).toEqual({ class_id: 12, name: '王小明', email: 'ming@example.com' });
    const s = await stringToSign(o, doc, req);
    const bodyHash = createHash('sha256').update(req.body).digest('hex');
    expect(s).toBe(['POST', '/bookings', '', '1797408000', '7f3c9a1e5b2d', bodyHash].join('\n'));
    const sig = createHmac('sha256', 'demo-secret').update(s).digest('hex');
    const curl = curlOf(o, doc, req, sig);
    expect(curl).toContain(`-H 'X-Signature: ${sig}'`);
    expect(curl).toContain("-H 'Idempotency-Key: b7e1c2d4-9f0a-4c1e-8a55-2f6d1e0b3c77'");
    expect(curl.startsWith("curl -X POST 'https://api.example.com/bookings'")).toBe(true);
  });
});
