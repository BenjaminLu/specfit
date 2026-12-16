// What a reply changed, folded into the lines the Chat tab shows (ui/chat-changes.ts).
import { expect, test } from 'bun:test';
import type { ChatChange } from '../src/chat.ts';
import { diffDocs } from '../src/diff.ts';
import { targetsOf } from '../src/ids.ts';
import { parseDoc } from '../src/parse/doc.ts';
import { foldChanges, labelsOf } from '../ui/chat-changes.ts';

const doc = (o: { table?: string; extra?: string; waitlist?: boolean; level?: string }) =>
  parseDoc(`# T

\`\`\`flow id=f
flowchart LR
  a[One]
  ${o.extra ? 'b-c[Two]\n  a --> b-c' : 'c[Three]\n  a --> c'}
\`\`\`
${o.waitlist ? '\n```sequence id=waitlist-join\nsequenceDiagram\n  participant u as User\n  participant s as Shop\n  %% @id m1\n  u->>s: join\n```\n' : ''}
\`\`\`erd id=core
Table classes {
  id int [pk]
  ${o.level ?? 'title varchar'}
}

Table ${o.table ?? 'bookings'} {
  id int [pk]
  class_id int
}

Ref: ${o.table ?? 'bookings'}.class_id > classes.id
\`\`\`
`);
const rows = (a: ReturnType<typeof doc>, b: ReturnType<typeof doc>, before = true) =>
  foldChanges(
    [...diffDocs(a, b)].map(([target, kind]): ChatChange => ({ target, kind, collateral: false })),
    before ? labelsOf(a) : null,
  ).map(r => `${r.kind} ${r.block ?? r.target} ${r.parts}`);

test('a block added or removed whole is one line', () => {
  expect(rows(doc({}), doc({ waitlist: true }))).toEqual(['new waitlist-join 2']);
  expect(rows(doc({ waitlist: true }), doc({}))).toEqual(['del waitlist-join 2']);
  expect(rows(doc({ waitlist: true }), doc({}), false)).toHaveLength(3);
});

test('a renamed table is one added and one removed, with its fields and its relation under each', () => {
  expect(rows(doc({}), doc({ table: 'orders' }))).toEqual(['new erd:core#orders 3', 'del erd:core#bookings 3']);
});

test('an edge goes with the step at its end, also when an id has a hyphen', () => {
  expect(rows(doc({}), doc({ extra: 'x' }))).toEqual(['new flow:f#b-c 1', 'del flow:f#c 1']);
});

test('one part of an element that stayed is named; several count under it', () => {
  expect(rows(doc({}), doc({ level: 'title text' }))).toEqual(['mod erd:core#classes.title 0']);
  expect(rows(doc({}), doc({ level: 'name varchar' }))).toEqual(['mod erd:core#classes 2']);
});

test('every element with an id has a label', () => {
  const d = doc({ waitlist: true });
  expect([...labelsOf(d).keys()].sort()).toEqual([...targetsOf(d).keys()].sort());
});
