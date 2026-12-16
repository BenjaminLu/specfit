// What waits for the person's decision (src/points.ts), and how a decision settles it in design.md.
import { beforeEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPoints, pointIn, readyComments } from '../src/points.ts';
import { DesignStore } from '../src/store.ts';

const M4 = 'sequence:booking#m4';
let dir: string;
let s: DesignStore;
const md = () => readFileSync(join(dir, 'design.md'), 'utf8');
const ready = () => readyComments(s.read().doc).map(c => c.id);
const open = () => openPoints(s.read().doc).map(p => p.id);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-points-'));
  cpSync(join(import.meta.dir, '../fixtures/coffee/design.md'), join(dir, 'design.md'));
  s = new DesignStore(dir);
  s.addComments([
    { target: [M4], text: 'To confirm: which status when full?' },
    { target: [M4], text: 'make it faster' },
    { target: ['erd:core#bookings'], text: 'add canceled_at' },
  ]);
  writeFileSync(join(dir, 'design.md'), `${md()}\n<!-- @sf-question id=q1 for=c2 target="${M4}" -->Cache it, or an index?<!-- /@sf-question -->\n`);
});

test('a "To confirm" comment and one the agent asked about wait; the rest is ready to apply', () => {
  expect(openPoints(s.read().doc)).toEqual([
    { id: 'c1', targets: [M4], text: 'which status when full?' },
    { id: 'c2', targets: [M4], text: 'Cache it, or an index?', comment: 'make it faster' },
  ]);
  expect(ready()).toEqual(['c3']);
});

describe('settling a point', () => {
  test('its decision replaces the comment and the question in one version; undo brings them back', () => {
    const before = md();
    const v = s.read().version;
    expect(s.addComments([{ target: [M4], text: 'add an index on class_id' }], ['c1', 'c2']).map(c => c.id)).toEqual(['c4']);
    expect(s.read().version).toBe(v + 1);
    expect(open()).toEqual([]);
    expect(ready().sort()).toEqual(['c3', 'c4']);
    expect(md()).not.toContain('@sf-question');
    s.undo();
    expect(md()).toBe(before);
  });

  test('one that needs no change only goes', () => {
    expect(s.addComments([], ['c1'])).toEqual([]);
    expect(open()).toEqual(['c2']);
    expect(s.history().at(-1)!.note).toBe('settle c1');
  });

  test('a text written by hand makes it ready, also when "To confirm" is left in front', () => {
    s.updateComment('c1', 'To confirm: return 409');
    s.updateComment('c2', 'add an index');
    expect(open()).toEqual([]);
    expect(ready().sort()).toEqual(['c1', 'c2', 'c3']);
    expect(md()).toContain('-->return 409<');
    expect(md()).not.toContain('@sf-question');
  });

  test('saving the same text again decides nothing', () => {
    s.updateComment('c2', 'make it faster');
    expect(open()).toEqual(['c1', 'c2']);
  });

  test('deleting it takes the question along', () => {
    s.deleteComment('c2');
    expect(md()).not.toContain('@sf-question');
  });
});

test('pointIn: the element, its parts and its block, and not one whose name only starts the same', () => {
  const p = { id: 'c1', targets: ['erd:core#bookings.id'], text: '' };
  expect(['erd:core#bookings.id', 'erd:core#bookings', 'erd:core'].every(x => pointIn(p, x))).toBe(true);
  expect(pointIn(p, 'erd:core#book')).toBe(false);
});
