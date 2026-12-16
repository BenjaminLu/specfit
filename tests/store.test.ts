import { beforeEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, rmSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesignStore, StaleError } from '../src/store.ts';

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
    expect(s.history().map(h => h.v)).toEqual([1, 3]);
    expect(file()).toBe(orig + 'C\n');
  });

  test('recording a hand edit leaves design.md alone, so an editor still writing it keeps its file', () => {
    const s = mk();
    writeFileSync(join(dir, 'design.md'), file() + '\nhand\n');
    const ino = statSync(join(dir, 'design.md')).ino;
    expect(s.read().version).toBe(2);
    expect(statSync(join(dir, 'design.md')).ino).toBe(ino);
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

  test('addComments adds them all as one version', () => {
    const s = mk();
    const before = s.read().version;
    const made = s.addComments([{ target: ['prose:doc#p-goal'], text: 'one' }, { target: ['sequence:booking#m1'], text: 'two' }]);
    expect(made.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(s.read().version).toBe(before + 1);
    expect(s.read().doc.comments.map(c => c.text).sort()).toEqual(['one', 'two']);
    s.undo();
    expect(s.read().doc.comments).toEqual([]);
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

  test('I1: deleting the highest comment never lets its id come back', () => {
    const s = mk();
    s.addComment([], 'one');
    s.addComment([], 'two');
    s.deleteComment('c2');
    expect(s.addComment([], 'three').id).toBe('c3');
    // survives a restart and an undo of the delete
    s.deleteComment('c3');
    expect(mk().addComment([], 'four').id).toBe('c4');
  });

  test('I1: the counter is seeded from the file and old snapshots', () => {
    const s = mk();
    s.addComment([], 'x');
    s.addComment([], 'y');
    s.deleteComment('c2');
    s.deleteComment('c1');
    rmSync(join(dir, 'history.json'));
    const fresh = mk(); // new history; seeds from design.md only here, snapshots were just made
    expect(fresh.addComment([], 'z').id).toBe('c3');
  });

  test('I2: writeMd with a stale expectHash records the hand edit and throws', () => {
    const s = mk();
    const orig = file();
    const { hash } = s.read();
    writeFileSync(join(dir, 'design.md'), orig + 'captain\n');
    expect(() => s.writeMd(orig + 'agent\n', 'agent', { expectHash: hash })).toThrow(StaleError);
    expect(file()).toBe(orig + 'captain\n');
    expect(s.history().at(-1)!.note).toBe('manual edit');
    // with the fresh hash it goes through
    s.writeMd(orig + 'agent\n', 'agent', { expectHash: s.read().hash });
    expect(file()).toBe(orig + 'agent\n');
  });

  test('I3: version numbers are never reissued after undo plus a write', () => {
    const s = mk();
    const orig = file();
    s.writeMd(orig + 'A\n', 'a');
    s.markHandoff(2);
    s.undo();
    const v = s.writeMd(orig + 'C\n', 'c');
    expect(v).toBe(3);
    expect(s.readVersion(2)).toBe(orig + 'A\n');
    expect(s.history().map(h => h.v)).toEqual([1, 3]);
    expect(s.undo()).toBe(1);
    expect(s.redo()).toBe(3);
  });

  test('I4: a comment on the last block of a file with no final newline keeps the fence closed', () => {
    const noNl = readFileSync(fixture, 'utf8').replace(/\n+$/, '');
    // make the last node a block
    const md = noNl + '\n\n```flow id=tail\nflowchart LR\n  a[A]\n  b[B]\n  a --> b\n```';
    writeFileSync(join(dir, 'design.md'), md);
    const s = mk();
    s.ensureIds();
    s.addComment(['flow:tail#a'], 'hi');
    const doc = s.read().doc;
    expect(doc.comments.map(c => c.text)).toEqual(['hi']);
    const tail = doc.nodes.find(n => 'kind' in n && n.id === 'tail')!;
    expect((tail as { error?: unknown }).error).toBeUndefined();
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

  test('ensureIds gives the elements without one an id, as one version, and is idempotent', () => {
    writeFileSync(join(dir, 'design.md'), `${file()}\n## 新段落\n\n新的一段話。\n`);
    const s = mk();
    const v0 = s.read().version;
    const first = s.ensureIds();
    expect(first).toEqual(['prose:doc#h-1', 'prose:doc#p-1']);
    expect(file()).toContain('<!-- @id h-1 -->\n## 新段落\n\n<!-- @id p-1 -->\n新的一段話。\n');
    expect(s.read().version).toBe(v0 + 1);
    expect(s.history().at(-1)!.note).toBe('ids 2');
    const v = s.read().version;
    expect(s.ensureIds()).toEqual([]);
    expect(s.read().version).toBe(v);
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
