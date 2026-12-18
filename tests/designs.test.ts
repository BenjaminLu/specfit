// The designs folder as a list (src/designs.ts): reading it never writes, and the old
// design/<name> layout is moved up once.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync } from 'node:fs';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesign, DesignExistsError, listDesigns, moveNested, moveNestedDetailed, trashDesign, TrashError } from '../src/designs.ts';
import { DesignStore } from '../src/store.ts';

const comment = (id: string, status: string) => `<!-- @sf-comment id=${id} target="prose:doc#p-goal" at=2026-12-16T10:00 status=${status} -->note ${id}<!-- /@sf-comment -->\n\n`;

/** Every file under `dir`, with its bytes, so "nothing was written" can be a plain equality. */
function snapshot(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const p = join(rel, e.name);
    if (e.isDirectory()) Object.assign(out, { [`${p}/`]: '' }, snapshot(dir, p));
    else out[p] = readFileSync(join(dir, p), 'utf8');
  }
  return out;
}

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-designs-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const root0 = process.getuid?.() === 0;

describe('listDesigns', () => {
  test('lists designs newest first, flags one it cannot read, skips the rest, and writes nothing', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'coffee'), { recursive: true });
    mkdirSync(join(home, 'tea'));
    mkdirSync(join(home, 'plain'));
    mkdirSync(join(home, 'broken', 'design.md'), { recursive: true });
    writeFileSync(join(home, 'stray.txt'), 'x');
    writeFileSync(join(home, 'coffee', 'design.md'), `# 咖啡\n\n本文\n\n${comment('c1', 'open')}${comment('c2', 'open')}${comment('c3', 'applied')}`);
    writeFileSync(join(home, 'tea', 'design.md'), 'no heading here\n');
    const old = new Date('2026-01-02T03:04:05Z');
    const mid = new Date('2026-06-05T00:00:00Z');
    const newest = new Date('2027-01-01T00:00:00Z');
    utimesSync(join(home, 'tea', 'design.md'), old, old);
    utimesSync(join(home, 'coffee', 'design.md'), mid, mid);
    utimesSync(join(home, 'broken', 'design.md'), newest, newest); // however new, an unreadable one goes last

    const before = snapshot(home);
    const list = listDesigns(home);
    expect(snapshot(home)).toEqual(before);

    expect(list.map(d => d.name)).toEqual(['coffee', 'tea', 'broken']);
    expect(list[0]).toMatchObject({ name: 'coffee', title: '咖啡', version: 1, openComments: 2 });
    expect(list[0]!.updated).toBe(mid.toISOString());
    expect(list[1]).toMatchObject({ name: 'tea', title: 'tea', openComments: 0, updated: old.toISOString() });
    expect(list[2]!.error).toBeTruthy();
    expect(list[0]!.error).toBeUndefined();
  });

  test('the version is the one the history is on', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'coffee'), { recursive: true });
    writeFileSync(join(home, 'coffee', 'design.md'), '# Coffee\n');
    const store = new DesignStore(join(home, 'coffee'));
    store.writeMd('# Coffee\n\nmore\n', 'edit');
    expect(listDesigns(home)[0]!.version).toBe(2);
  });

  test('a missing home is an empty list and stays missing', () => {
    const home = join(root, 'nowhere');
    expect(listDesigns(home)).toEqual([]);
    expect(existsSync(home)).toBe(false);
  });
});

describe('listDesigns and permissions', () => {
  test.skipIf(root0)('a folder that cannot be searched is a row with error; the home that cannot be read throws', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'ok'), { recursive: true });
    mkdirSync(join(home, 'locked', 'inner'), { recursive: true });
    writeFileSync(join(home, 'ok', 'design.md'), '# ok\n');
    writeFileSync(join(home, 'locked', 'design.md'), '# locked\n');
    chmodSync(join(home, 'locked'), 0o000);
    try {
      const list = listDesigns(home);
      expect(list.map(d => d.name).sort()).toEqual(['locked', 'ok']);
      expect(list.find(d => d.name === 'locked')!.error).toBeTruthy();
      expect(list.find(d => d.name === 'ok')!.error).toBeUndefined();
    } finally {
      chmodSync(join(home, 'locked'), 0o755);
    }
    chmodSync(home, 0o000);
    try {
      expect(() => listDesigns(home)).toThrow(/EACCES|permission/i);
    } finally {
      chmodSync(home, 0o755);
    }
  });

  test.skipIf(root0)('an unreadable history.json is an error row, not version 1', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'a'), { recursive: true });
    writeFileSync(join(home, 'a', 'design.md'), '# a\n');
    writeFileSync(join(home, 'a', 'history.json'), '{}');
    chmodSync(join(home, 'a', 'history.json'), 0o000);
    try {
      expect(listDesigns(home)[0]!.error).toBeTruthy();
    } finally {
      chmodSync(join(home, 'a', 'history.json'), 0o644);
    }
  });
});

describe('createDesign', () => {
  test('makes the folder with a one-line design.md, and a taken name is refused', () => {
    const home = join(root, 'home');
    createDesign(home, 'tea');
    expect(readFileSync(join(home, 'tea', 'design.md'), 'utf8')).toBe('# tea\n');
    expect(() => createDesign(home, 'tea')).toThrow(DesignExistsError);
    mkdirSync(join(home, 'plain'));
    expect(() => createDesign(home, 'plain')).toThrow(DesignExistsError);
  });
});

describe('moveNested', () => {
  const nested = (home: string, name: string) => {
    const d = join(home, 'design', name);
    mkdirSync(join(d, '.history'), { recursive: true });
    mkdirSync(join(d, '.chat'));
    writeFileSync(join(d, 'design.md'), `# ${name}\n`);
    writeFileSync(join(d, 'history.json'), '{}');
    writeFileSync(join(d, '.history', '1.md'), `# ${name}\n`);
    writeFileSync(join(d, '.chat', 'a.jsonl'), '{}\n');
  };

  test('moves design/<name> up with its .history and .chat; a leftover design/ with only .gitignore may stay', () => {
    const home = join(root, 'home');
    nested(home, 'coffee');
    writeFileSync(join(home, 'design', '.gitignore'), '*/.chat/\n');
    expect(moveNested(home)).toEqual(['coffee']);
    for (const f of ['design.md', 'history.json', '.history/1.md', '.chat/a.jsonl']) expect(existsSync(join(home, 'coffee', f))).toBe(true);
    expect(existsSync(join(home, 'design', 'coffee'))).toBe(false);
    expect(moveNested(home)).toEqual([]);
  });

  test('a name already taken at the top: both stay where they are', () => {
    const home = join(root, 'home');
    nested(home, 'coffee');
    mkdirSync(join(home, 'coffee'));
    writeFileSync(join(home, 'coffee', 'design.md'), '# mine\n');
    expect(moveNested(home)).toEqual([]);
    expect(readFileSync(join(home, 'coffee', 'design.md'), 'utf8')).toBe('# mine\n');
    expect(existsSync(join(home, 'design', 'coffee', 'design.md'))).toBe(true);
  });

  test('a design that is itself called "design" is not the old nesting', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'design', 'sub'), { recursive: true });
    writeFileSync(join(home, 'design', 'design.md'), '# design\n');
    writeFileSync(join(home, 'design', 'sub', 'design.md'), '# sub\n');
    expect(moveNested(home)).toEqual([]);
    expect(existsSync(join(home, 'design', 'sub', 'design.md'))).toBe(true);
    expect(existsSync(join(home, 'sub'))).toBe(false);
  });

  test('never follows a link: a symlinked design/ or a symlinked design inside it stays', () => {
    const outside = join(root, 'outside');
    mkdirSync(join(outside, 'x'), { recursive: true });
    writeFileSync(join(outside, 'x', 'design.md'), '# x\n');
    const a = join(root, 'a');
    mkdirSync(a);
    symlinkSync(outside, join(a, 'design'));
    expect(moveNested(a)).toEqual([]);
    expect(existsSync(join(outside, 'x', 'design.md'))).toBe(true);

    const b = join(root, 'b');
    mkdirSync(join(b, 'design'), { recursive: true });
    symlinkSync(join(outside, 'x'), join(b, 'design', 'x'));
    expect(moveNested(b)).toEqual([]);
    expect(lstatSync(join(b, 'design', 'x')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(b, 'x'))).toBe(false);
  });

  test('a design whose round is still running, or that a live Specfit has open, is not moved, one whose holder is gone is; a taken name is reported', () => {
    const home = join(root, 'home');
    nested(home, 'busy');
    nested(home, 'stale');
    nested(home, 'served');
    nested(home, 'taken');
    writeFileSync(join(home, 'design', 'busy', '.round.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    writeFileSync(join(home, 'design', 'served', '.server.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), url: 'http://127.0.0.1:59999' }));
    writeFileSync(join(home, 'design', 'stale', '.server.lock'), JSON.stringify({ pid: 99_999_999, at: '2026-01-01T00:00:00.000Z', url: 'http://127.0.0.1:59998' }));
    writeFileSync(join(home, 'design', 'stale', '.round.lock'), JSON.stringify({ pid: 99_999_999, at: '2026-01-01T00:00:00.000Z' }));
    mkdirSync(join(home, 'taken'));
    const r = moveNestedDetailed(home);
    expect(r.moved).toEqual(['stale']);
    expect(r.skipped.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'busy', reason: 'running' },
      { name: 'served', reason: 'open', detail: 'http://127.0.0.1:59999' },
      { name: 'taken', reason: 'taken' },
    ]);
    expect(existsSync(join(home, 'design', 'busy', 'design.md'))).toBe(true);
    expect(existsSync(join(home, 'busy'))).toBe(false);
  });

  test('design/specfit.json comes up to <home>/specfit.json when that is absent, and stays when it is not', () => {
    const a = join(root, 'a');
    nested(a, 'x');
    writeFileSync(join(a, 'design', 'specfit.json'), '{"lang":"en"}');
    expect(moveNestedDetailed(a).settings).toBe('moved');
    expect(readFileSync(join(a, 'specfit.json'), 'utf8')).toBe('{"lang":"en"}');
    expect(existsSync(join(a, 'design', 'specfit.json'))).toBe(false);

    const b = join(root, 'b');
    nested(b, 'x');
    writeFileSync(join(b, 'design', 'specfit.json'), '{"lang":"en"}');
    writeFileSync(join(b, 'specfit.json'), '{"lang":"zh-TW"}');
    expect(moveNestedDetailed(b).settings).toBe('kept');
    expect(readFileSync(join(b, 'specfit.json'), 'utf8')).toBe('{"lang":"zh-TW"}');
    expect(existsSync(join(b, 'design', 'specfit.json'))).toBe(true);
  });

  test.skipIf(root0)('a move that fails is skipped with its reason, and the design stays where it was', () => {
    const home = join(root, 'home');
    nested(home, 'coffee');
    chmodSync(home, 0o555); // the rename into home is refused
    try {
      const r = moveNestedDetailed(home);
      expect(r.moved).toEqual([]);
      expect(r.skipped).toHaveLength(1);
      expect(r.skipped[0]).toMatchObject({ name: 'coffee', reason: 'failed' });
      expect(r.skipped[0]!.detail).toMatch(/EACCES|permission/i);
      expect(existsSync(join(home, 'design', 'coffee', 'design.md'))).toBe(true);
    } finally {
      chmodSync(home, 0o755);
    }
  });

  test.skipIf(root0)('a design/ that cannot be read throws, it is not taken for nothing', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'design'), { recursive: true });
    chmodSync(join(home, 'design'), 0o000);
    try {
      expect(() => moveNested(home)).toThrow(/EACCES|permission/i);
    } finally {
      chmodSync(join(home, 'design'), 0o755);
    }
  });

  test('a missing home or no design/ is nothing to do', () => {
    expect(moveNested(join(root, 'nowhere'))).toEqual([]);
    mkdirSync(join(root, 'empty'));
    expect(moveNested(join(root, 'empty'))).toEqual([]);
  });
});

describe('trashDesign', () => {
  const held = (pid: number, url?: string) => JSON.stringify({ pid, at: new Date().toISOString(), ...(url ? { url } : {}) });

  test('moves the folder, whole, to .trash under a dated name, and the list no longer has it', () => {
    createDesign(root, 'old');
    writeFileSync(join(root, 'old', 'notes.txt'), 'kept');
    const to = trashDesign(root, 'old', new Date('2026-12-18T09:05:07'));
    expect(to).toBe(join(root, '.trash', 'old-20261218-090507'));
    expect(readFileSync(join(to, 'notes.txt'), 'utf8')).toBe('kept');
    expect(existsSync(join(root, 'old'))).toBe(false);
    expect(listDesigns(root)).toEqual([]);
    // The same name, made and deleted again, keeps both.
    createDesign(root, 'old');
    expect(trashDesign(root, 'old', new Date('2026-12-18T09:05:07'))).toBe(join(root, '.trash', 'old-20261218-090507-2'));
  });

  test('refuses what is no design, one an agent is working on, and one another Specfit has open', () => {
    expect(() => trashDesign(root, 'none')).toThrow(TrashError);
    expect(() => trashDesign(root, '../x')).toThrow(/not a design name/);
    mkdirSync(join(root, 'plain'));
    expect(() => trashDesign(root, 'plain')).toThrow(/no design/);
    createDesign(root, 'busy');
    writeFileSync(join(root, 'busy', '.round.lock'), held(process.pid));
    expect(() => trashDesign(root, 'busy')).toThrow(/agent is working on it/);
    createDesign(root, 'served');
    writeFileSync(join(root, 'served', '.server.lock'), held(process.ppid, 'http://127.0.0.1:59999/d/served/'));
    expect(() => trashDesign(root, 'served')).toThrow(/open in another Specfit.*59999/);
    expect(existsSync(join(root, 'busy', 'design.md')) && existsSync(join(root, 'served', 'design.md'))).toBe(true);
    // Open in this Specfit, or a lock its process left: it goes.
    createDesign(root, 'mine');
    writeFileSync(join(root, 'mine', '.server.lock'), held(process.pid, 'http://127.0.0.1:4870/d/mine/'));
    createDesign(root, 'stale');
    writeFileSync(join(root, 'stale', '.server.lock'), held(99_999_999, 'http://127.0.0.1:59998'));
    trashDesign(root, 'mine');
    trashDesign(root, 'stale');
    expect(listDesigns(root).map(d => d.name).sort()).toEqual(['busy', 'served']);
  });
});
