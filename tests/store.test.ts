import { beforeEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesignStore } from '../src/store.ts';

const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
let dir: string;
const clock = () => new Date(2026, 11, 16, 14, 31, 45);
const mk = () => new DesignStore(dir, clock);
const file = () => readFileSync(join(dir, 'design.md'), 'utf8');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-store-'));
  mkdirSync(dir, { recursive: true });
  cpSync(fixture, join(dir, 'design.md'));
});

describe('DesignStore', () => {
  test('writeMd snapshots the previous text to .history/<v>.md and bumps the version', () => {
    const s = mk();
    const orig = file();
    expect(s.read().version).toBe(1);
    const v = s.writeMd(orig + '\nextra\n', 'add extra');
    expect(v).toBe(2);
    expect(readFileSync(join(dir, '.history/1.md'), 'utf8')).toBe(orig);
    expect(file()).toBe(orig + '\nextra\n');
    expect(s.readVersion(2)).toBe(orig + '\nextra\n');
    expect(s.history().map(h => h.v)).toEqual([1, 2]);
  });

  test('undo restores the previous version exactly and redo the next', () => {
    const s = mk();
    const orig = file();
    s.writeMd(orig + 'A\n', 'a');
    s.writeMd(orig + 'A\nB\n', 'b');
    expect(s.undo()).toBe(2);
    expect(file()).toBe(orig + 'A\n');
    expect(s.undo()).toBe(1);
    expect(file()).toBe(orig);
    expect(s.undo()).toBeNull();
    expect(s.redo()).toBe(2);
    expect(s.redo()).toBe(3);
    expect(file()).toBe(orig + 'A\nB\n');
    expect(s.redo()).toBeNull();
  });

  test('a write after undo drops the redo tail', () => {
    const s = mk();
    const orig = file();
    s.writeMd(orig + 'A\n', 'a');
    s.undo();
    s.writeMd(orig + 'C\n', 'c');
    expect(s.redo()).toBeNull();
    expect(s.history().map(h => h.v)).toEqual([1, 2]);
    expect(file()).toBe(orig + 'C\n');
  });

  test('undo after a manual edit keeps the edit as its own version', () => {
    const s = mk();
    const orig = file();
    s.read();
    writeFileSync(join(dir, 'design.md'), orig + 'hand\n');
    const r = s.read();
    expect(r.version).toBe(2);
    expect(s.history()[1]!.note).toBe('manual edit');
    expect(s.undo()).toBe(1);
    expect(file()).toBe(orig);
    expect(s.redo()).toBe(2);
    expect(file()).toBe(orig + 'hand\n');
  });

  test('comments write markers next to their first target', () => {
    const s = mk();
    s.ensureIds();
    const c1 = s.addComment(['sequence:booking#m1'], 'slow');
    expect(c1).toMatchObject({ id: 'c1', at: '2026-12-16T14:31', status: 'open', target: ['sequence:booking#m1'] });
    const c2 = s.addComment(['prose:doc#p-goal'], 'reword');
    expect(c2.id).toBe('c2');
    const md = file();
    const lines = md.split('\n');
    const i1 = lines.findIndex(l => l.includes('@sf-comment id=c1'));
    expect(lines[i1 - 1]).toBe('```');
    const i2 = lines.findIndex(l => l.includes('@sf-comment id=c2'));
    expect(lines[i2 - 1]).toContain('讓想學手沖咖啡');
    const doc = s.read().doc;
    expect(doc.comments.map(c => c.id).sort()).toEqual(['c1', 'c2']);
  });

  test('comment text with --> round-trips', () => {
    const s = mk();
    s.ensureIds();
    s.addComment(['prose:doc#p-goal'], 'a --> b & c\nline2');
    expect(s.read().doc.comments[0]!.text).toBe('a --> b & c\nline2');
  });

  test('empty target appends at the end; ids never reused', () => {
    const s = mk();
    s.addComment([], 'general');
    expect(file().trimEnd().endsWith('<!-- /@sf-comment -->')).toBe(true);
    s.addComment([], 'second');
    s.deleteComment('c1');
    expect(s.addComment([], 'again').id).toBe('c3');
  });

  test('deleting a comment removes only its marker', () => {
    const s = mk();
    s.ensureIds();
    const before = file();
    s.addComment(['prose:doc#p-goal'], 'x');
    s.deleteComment('c1');
    expect(file()).toBe(before);
    expect(s.history().at(-1)!.note).toBe('delete comment c1');
  });

  test('update and setStatus are versions', () => {
    const s = mk();
    s.addComment([], 'one');
    s.addComment([], 'two');
    s.updateComment('c1', 'uno');
    s.setStatus(['c1', 'c2'], 'applying');
    const docs = s.read().doc.comments;
    expect(docs.map(c => [c.text, c.status])).toEqual([['uno', 'applying'], ['two', 'applying']]);
    expect(s.history().map(h => h.note).slice(-3)).toEqual(['comment c2', 'edit comment c1', 'status applying c1,c2']);
  });

  test('ensureIds is idempotent', () => {
    const s = mk();
    const first = s.ensureIds();
    const v = s.read().version;
    expect(s.ensureIds()).toEqual([]);
    expect(s.read().version).toBe(v);
    expect(first.length >= 0).toBe(true);
  });

  test('history survives a restart and handoff marks', () => {
    const s = mk();
    s.addComment([], 'x');
    s.markHandoff(2);
    const s2 = mk();
    expect(s2.history()).toEqual(s.history());
    expect(s2.lastHandoff()).toBe(2);
    expect(s2.read().version).toBe(2);
    expect(existsSync(join(dir, 'history.json'))).toBe(true);
  });
});
