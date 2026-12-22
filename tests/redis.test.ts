import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDoc, relatedOf } from '../src/check.ts';
import { criteria } from '../src/export/handoff.ts';
import { diffDocs } from '../src/diff.ts';
import { targetsOf } from '../src/ids.ts';
import { isBlock, type RedisBlock } from '../src/model.ts';
import { parseDoc, serializeDoc } from '../src/parse/doc.ts';
import { parseRedis } from '../src/parse/redis.ts';

const fixture = readFileSync(join(import.meta.dir, '../fixtures/coffee-en/design.md'), 'utf8');
const redisOf = (md: string) => parseDoc(md).nodes.filter(isBlock).find((b): b is RedisBlock => b.kind === 'redis')!;
const doc = (redis: string, rest = '') => `# T\n\n${rest}\`\`\`redis id=cache\n${redis}\`\`\`\n`;

const ERD = '```erd id=core\nTable classes {\n  id int [pk]\n  seats int\n}\n```\n\n';
const API = '```openapi id=api\nopenapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths:\n  /bookings:\n    post:\n      operationId: createBooking\n      responses:\n        "204": { description: ok }\n```\n\n';

describe('the redis block', () => {
  test('the fixture parses, and round-trips byte for byte', () => {
    const b = redisOf(fixture);
    expect(b.error).toBeUndefined();
    expect(b.actors.map(a => [a.name, a.kind])).toEqual([
      ['syncUpcoming', 'job'],
      ['notify-service', 'service'],
    ]);
    expect(b.keys.map(k => [k.key, k.type])).toEqual([
      ['class:{class_id}:seats', 'hash'],
      ['booking:lock:{class_id}:{email}', 'string'],
      ['classes:upcoming', 'zset'],
      ['booking:events', 'stream'],
    ]);
    const seats = b.keys[0]!;
    expect(seats.fields[0]).toEqual({ name: 'left', type: 'int', meaning: 'seats left; below 0 rolls back', example: '7' });
    expect(seats.source).toBe('classes.seats');
    expect(seats.writes[0]).toEqual({ by: 'postBookings', cmd: 'HINCRBY -1', field: 'left' });
    expect(b.keys[3]!.writes[0]).toEqual({ by: 'postBookings', cmd: 'XADD', field: '' });
    expect(serializeDoc(parseDoc(fixture))).toBe(fixture);
  });

  test('keys and fields are targets', () => {
    const t = targetsOf(parseDoc(fixture));
    expect(t.has('redis:cache#class:{class_id}:seats')).toBe(true);
    expect(t.has('redis:cache#class:{class_id}:seats.left')).toBe(true);
    expect(t.get('redis:cache#booking:events.at')?.kind).toBe('redis');
  });

  test('a bad block is an error on its line, never a throw', () => {
    expect(parseRedis('keys: [').error).toBeTruthy();
    expect(parseRedis('- a\n- b\n').error?.message).toMatch(/Redis block/);
    expect(parseRedis('keys:\n  - key: a\n    type: tree\n').error).toEqual({ line: 3, message: expect.stringMatching(/type must be one of/) });
    expect(parseRedis('keys:\n  - key: "a b"\n    type: string\n').error?.line).toBe(2);
    expect(parseRedis('keys:\n  - key: a\n    type: hash\n    fields:\n      - { name: x.y }\n').error?.message).toMatch(/dot/);
    expect(parseRedis('keys:\n  - key: a\n    type: string\n  - key: a\n    type: string\n').error?.message).toMatch(/twice/);
    expect(parseRedis('keys:\n  - key: a\n    type: string\n    writes:\n      - { by: x }\n').error?.message).toMatch(/cmd/);
    expect(parseRedis('a: &a [1]\nb: [*a, *a]\n').error).toBeUndefined();
    const doc1 = parseDoc(doc('keys: [\n'));
    expect(doc1.nodes.filter(isBlock)[0]!.error).toBeTruthy();
  });

  test('an empty block parses to no keys', () => {
    expect(parseRedis('')).toEqual({ actors: [], keys: [] });
  });
});

describe('the redis checks', () => {
  const keys = (body: string) => `keys:\n  - key: "class:{id}:seats"\n    type: hash\n    fields:\n      - { name: left, type: int }\n${body}`;

  test('the fixture has one: a reader that is not an operation or an actor', () => {
    const issues = checkDoc(parseDoc(fixture)).filter(i => i.target.startsWith('redis:'));
    expect(issues.map(i => [i.target, i.key])).toEqual([['redis:cache#booking:lock:{class_id}:{email}', 'by retryBooking']]);
  });

  test('a by that is an operation or an actor is fine', () => {
    const md = doc(`actors:\n  - { name: sync, kind: job }\n${keys('    writes:\n      - { by: createBooking, cmd: HINCRBY, field: left }\n      - { by: sync, cmd: HSET }\n')}`, API);
    expect(checkDoc(parseDoc(md)).filter(i => i.target.startsWith('redis:'))).toEqual([]);
  });

  test('a field the key does not have', () => {
    const md = doc(keys('    reads:\n      - { by: createBooking, cmd: HGET, field: right }\n'), API);
    expect(checkDoc(parseDoc(md)).map(i => i.key)).toEqual(['field right']);
  });

  test('a source whose table or column is not in the ERD; none checked without an ERD', () => {
    const at = (source: string, rest = ERD) => checkDoc(parseDoc(doc(keys(`    source: ${source}\n`), rest))).map(i => i.key);
    expect(at('classes.seats')).toEqual([]);
    expect(at('classes')).toEqual([]);
    expect(at('classes.price')).toEqual(['source classes.price']);
    expect(at('rooms.seats')).toEqual(['source rooms.seats']);
    expect(at('rooms.seats', '')).toEqual([]);
  });

  test('a key relates to the operations that touch it and the table it comes from, and back', () => {
    const d = parseDoc(fixture);
    expect(relatedOf(d, 'redis:cache#class:{class_id}:seats')).toEqual(expect.arrayContaining(['openapi:api#postBookings', 'openapi:api#getClasses', 'erd:core#classes']));
    expect(relatedOf(d, 'redis:cache#class:{class_id}:seats.left')).toContain('openapi:api#postBookings');
    expect(relatedOf(d, 'openapi:api#getClasses')).toContain('redis:cache#classes:upcoming');
    expect(relatedOf(d, 'erd:core#bookings')).toContain('redis:cache#booking:events');
  });

  test('the diff marks a changed field and a changed key', () => {
    const a = parseDoc(fixture);
    const b = parseDoc(fixture.replace('example: "7"', 'example: "9"').replace('ttl: 10s', 'ttl: 30s'));
    const diff = diffDocs(a, b);
    expect(diff.get('redis:cache#class:{class_id}:seats.left')).toBe('mod');
    expect(diff.get('redis:cache#booking:lock:{class_id}:{email}')).toBe('mod');
    expect(diff.get('redis:cache#class:{class_id}:seats')).toBeUndefined();
  });
});

describe('the skills teach the block', () => {
  const skill = (name: string) => readFileSync(join(import.meta.dir, `../skills/${name}/SKILL.md`), 'utf8').replace(/\s+/g, ' ');
  for (const name of ['design-import', 'design-chat', 'design-chat-session', 'design-apply'])
    test(`${name} has the redis block, and never an empty one`, () => {
      const text = skill(name);
      expect(text).toContain('`redis`');
      expect(text).toMatch(/only when the design (stores something|keeps data) in Redis/);
      expect(text).toMatch(/never (add )?an empty one/);
    });
  for (const name of ['design-import', 'design-chat', 'design-chat-session', 'design-apply', 'design-discuss'])
    test(`${name} names the redis targets`, () => expect(skill(name)).toMatch(/`redis:<block(Id)?>#<key>` or `#<key>\.<field>`/));

  test('generate gets the redis format with the other blocks', async () => {
    const { skillText } = await import('../src/agent.ts');
    const text = skillText('design-generate');
    expect(text).toContain('```redis id=<id>');
    expect(text).toContain('## The blocks');
  });
});

test('an agent that adds an empty redis block is refused; one that fills it is not', async () => {
  const { idProblems } = await import('../src/agent.ts');
  const work = parseDoc('# T\n\nText.\n');
  expect(idProblems(work, parseDoc(doc('keys: []\n')), [])).toEqual([expect.stringMatching(/redis:cache has no keys/)]);
  expect(idProblems(work, parseDoc(doc('keys:\n  - { key: a, type: string }\n')), [])).toEqual([]);
});

test("the handoff's Redis criterion quotes the TTL, the writers and readers, and the invalidation as code", () => {
  const md = doc('keys:\n  - key: k\n    type: string\n    ttl: <b>60s</b>\n    invalidate: "*on* [x](y)"\n    writes:\n      - by: "**job**"\n        cmd: SET\n');
  const c = criteria(parseDoc(md), 'en').find(x => x.text.startsWith('Redis key'))!;
  expect(c.text).toContain('TTL `<b>60s</b>`');
  expect(c.text).toContain('written by `**job**` `SET`');
  expect(c.text).toContain('invalidated: `*on* [x](y)`');
});

test('a key or a field too long for its target to be a target is an error on its line', () => {
  // redis:<id>#<key> and redis:<id>#<key>.<field> must fit MAX_TARGET (256).
  const id = 'c'.repeat(60);
  const of = (redis: string) => redisOf(`# T\n\n\`\`\`redis id=${id}\n${redis}\`\`\`\n`);
  const room = 256 - `redis:${id}#`.length;
  expect(of(`keys:\n  - key: ${'k'.repeat(room)}\n    type: string\n`).error).toBeUndefined();
  expect(of(`keys:\n  - key: ${'k'.repeat(room + 1)}\n    type: string\n`).error).toEqual({ line: 2, message: expect.stringMatching(/too long to be a target/) });
  const key = 'k'.repeat(100);
  const field = 'f'.repeat(room - key.length - 1);
  expect(of(`keys:\n  - key: ${key}\n    type: hash\n    fields:\n      - name: ${field}x\n`).error).toEqual({ line: 5, message: expect.stringMatching(/too long to be a target/) });
  expect(of(`keys:\n  - key: ${key}\n    type: hash\n    fields:\n      - name: ${field}\n`).error).toBeUndefined();
});

test('relatedOf a field takes the key it belongs to, the longest that matches, not one that only starts the same', () => {
  const md = doc(
    'actors:\n  - name: a\n  - name: b\nkeys:\n  - key: cache\n    type: hash\n    fields:\n      - name: v2\n    writes:\n      - by: createBooking\n        cmd: HSET\n  - key: cache.v2.x\n    type: string\n',
    API,
  );
  // cache.v2.x is a key of its own: not the field v2 of cache.
  expect(relatedOf(parseDoc(md), 'redis:cache#cache.v2.x')).toEqual([]);
  expect(relatedOf(parseDoc(md), 'redis:cache#cache.v2')).toContain('openapi:api#createBooking');
});
