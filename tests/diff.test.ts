import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDoc } from '../src/parse/doc.ts';
import { diffDocs } from '../src/diff.ts';

const md = readFileSync(join(import.meta.dir, '../fixtures/coffee/design.md'), 'utf8');
const d = (src: string) => parseDoc(src);

describe('diffDocs', () => {
  test('a diff against itself is empty', () => {
    expect(diffDocs(d(md), d(md)).size).toBe(0);
  });

  test('adding a message gives new', () => {
    const next = md.replace('  %% @id m8\n', '  %% @id m9\n  app->>user: 再提醒一次\n  %% @id m8\n');
    expect(diffDocs(d(md), d(next)).get('sequence:booking#m9')).toBe('new');
  });

  test('changing a label gives mod', () => {
    const next = md.replace('選時段', '挑時段');
    expect(diffDocs(d(md), d(next)).get('flow:user-booking#pick')).toBe('mod');
  });

  test('removing a field gives del, and the table is not mod', () => {
    const next = md.replace('  seats int\n', '');
    const r = diffDocs(d(md), d(next));
    expect(r.get('erd:core#classes.seats')).toBe('del');
    expect(r.has('erd:core#classes')).toBe(false);
  });

  test('a field added to a component schema marks the response that returns it', () => {
    const next = md.replace("        email: { type: string, format: email, example: ming@example.com }\n        created_at", "        email: { type: string, format: email, example: ming@example.com }\n        status: { type: string, enum: [pending, confirmed] }\n        created_at");
    expect(next).not.toBe(md);
    expect(diffDocs(d(md), d(next)).get('openapi:api#postBookings@201')).toBe('mod');
  });

  test('reordering without changing gives no entries', () => {
    const next = md.replace('  pick[選時段]\n  fill[填資料]\n', '  fill[填資料]\n  pick[選時段]\n');
    expect(next).not.toBe(md);
    expect(diffDocs(d(md), d(next)).size).toBe(0);
  });
});
