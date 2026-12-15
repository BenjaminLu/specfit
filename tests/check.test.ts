import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDoc } from '../src/parse/doc.ts';
import { checkDoc, relatedOf } from '../src/check.ts';

const md = readFileSync(join(import.meta.dir, '../fixtures/coffee/design.md'), 'utf8');
const check = (src: string) => checkDoc(parseDoc(src));

describe('checkDoc', () => {
  test('sequence call missing from OpenAPI: one issue plus one API placeholder', () => {
    const issues = check(md);
    expect(issues.filter(i => !i.placeholderFor)).toEqual([
      expect.objectContaining({ target: 'sequence:booking#m2', key: 'GET /classes/{id}/seats' }),
    ]);
    const ph = issues.filter(i => i.placeholderFor);
    expect(ph).toHaveLength(1);
    expect(ph[0]).toMatchObject({ target: 'openapi:api#missing:GET /classes/{id}/seats', placeholderFor: 'openapi:api' });
    expect(ph[0]!.message.en).toBe('API view has no GET /classes/{id}/seats');
  });

  test('x-table naming a missing table', () => {
    const issues = check(md.replace('x-table: [bookings, classes]', 'x-table: [payments]'));
    expect(issues.map(i => i.target)).toContain('openapi:api#postBookings');
  });

  test('flow api annotation missing', () => {
    const issues = check(md.replace('%% @api submit POST /bookings', '%% @api submit POST /orders'));
    expect(issues.find(i => i.target === 'flow:user-booking#submit')?.key).toBe('POST /orders');
  });

  test('relation type mismatch', () => {
    const issues = check(md.replace('class_id int', 'class_id varchar'));
    expect(issues.map(i => i.target)).toContain('erd:core#rel:bookings.class_id>classes.id');
  });

  test('relation endpoint missing', () => {
    const doc = parseDoc(md);
    const erd = doc.nodes.find(n => 'kind' in n && n.kind === 'erd');
    if (!erd || erd.kind !== 'erd') throw new Error('no erd');
    erd.rels.push({ id: 'rel:bookings.nope>classes.id', from: 'bookings.nope', to: 'classes.id' });
    expect(checkDoc(doc).map(i => i.target)).toContain('erd:core#rel:bookings.nope>classes.id');
  });

  const composite = (secondType: string) =>
    md
      .replace('  seats int\n}', `  seats int\n  grp int\n\n  indexes {\n    (id, grp) [unique]\n  }\n}`)
      .replace('  class_id int\n', `  class_id int\n  class_grp ${secondType}\n`)
      .replace('Ref: bookings.class_id > classes.id', 'Ref: bookings.class_id > classes.id\nRef: bookings.(class_id, class_grp) > classes.(id, grp)');

  test('a valid composite relation gives no issue', () => {
    const doc = parseDoc(composite('int'));
    expect(doc.nodes.some(n => 'kind' in n && n.kind === 'erd' && n.rels.some(r => r.from.includes(',')))).toBe(true);
    expect(checkDoc(doc).filter(i => i.target.startsWith('erd:'))).toEqual([]);
  });

  test('a composite relation with one mismatched position gives one issue', () => {
    const issues = checkDoc(parseDoc(composite('varchar'))).filter(i => i.target.startsWith('erd:'));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.target).toContain('rel:bookings.class_id,class_grp>classes.id,grp');
  });

  test('a block with a parse error yields no false issues from that block', () => {
    const broken = md.replace('openapi: 3.1.0', 'openapi: [unclosed');
    const issues = check(broken);
    expect(issues).toEqual([]);
    const badErd = md.replace('Table classes {', 'Table classes {{{');
    expect(check(badErd).filter(i => i.target.startsWith('erd:') || i.key.startsWith('x-table'))).toEqual([]);
  });

  test('duplicate operationId is an issue on the second occurrence', () => {
    const issues = check(md.replace('operationId: getClasses', 'operationId: postBookings'));
    expect(issues.filter(i => i.key === 'duplicate id postBookings')).toHaveLength(1);
  });

  test('duplicate prose id is an issue', () => {
    const issues = check(md.replace('<!-- @id p-out -->', '<!-- @id p-goal -->'));
    expect(issues.filter(i => i.key === 'duplicate id p-goal')).toEqual([expect.objectContaining({ target: 'prose:doc#p-goal' })]);
  });
});

describe('relatedOf', () => {
  test('an operation links to its calls, tables and flow nodes', () => {
    const r = relatedOf(parseDoc(md), 'openapi:api#postBookings');
    expect(r).toContain('sequence:booking#m4');
    expect(r).toContain('erd:core#bookings');
    expect(r).toContain('flow:user-booking#submit');
  });

  test('a message links back to its operation and tables', () => {
    const r = relatedOf(parseDoc(md), 'sequence:booking#m4');
    expect(r).toContain('openapi:api#postBookings');
    expect(r).toContain('erd:core#bookings');
  });

  test('a table links to the operations using it', () => {
    expect(relatedOf(parseDoc(md), 'erd:core#classes')).toEqual(expect.arrayContaining(['openapi:api#getClasses', 'openapi:api#postBookings']));
  });
});
