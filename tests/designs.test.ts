// The designs folder as a list (src/designs.ts): reading it never writes, and the old
// design/<name> layout is moved up once.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesign, DesignExistsError, listDesigns, moveNested } from '../src/designs.ts';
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

  test('a missing home or no design/ is nothing to do', () => {
    expect(moveNested(join(root, 'nowhere'))).toEqual([]);
    mkdirSync(join(root, 'empty'));
    expect(moveNested(join(root, 'empty'))).toEqual([]);
  });
});
