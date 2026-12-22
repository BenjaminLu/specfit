// A design's own files (src/files.ts): listing, adding with refusals, moving, removing to the trash, viewing.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addRef, setIssueSnapshot } from '../src/refs.ts';
import { addFiles, fileSize, fileView, listFiles, MAX_FILE_BYTES, moveFile, removePath, taskFiles } from '../src/files.ts';

let home: string;
let dir: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-files-')));
  dir = join(home, 'coffee');
  mkdirSync(dir);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const bytes = (s: string) => new TextEncoder().encode(s);
const item = (path: string, s = 'x') => ({ path, bytes: bytes(s) });
const names = (nodes: ReturnType<typeof listFiles>): string[] => nodes.map(n => n.name);

test('files are listed folders first, then names case-insensitively, with the count in a folder', () => {
  addFiles(dir, [item('b.md'), item('A.md'), item('notes/z.md'), item('notes/sub/y.md'), item('Archive/q.md')]);
  const tree = listFiles(dir);
  expect(names(tree)).toEqual(['Archive', 'notes', 'A.md', 'b.md']);
  const notes = tree.find(n => n.name === 'notes')!;
  expect(notes.type === 'dir' && notes.count).toBe(2);
  expect(notes.type === 'dir' && names(notes.children)).toEqual(['sub', 'z.md']);
  expect(listFiles(join(home, 'none'))).toEqual([]);
});

test('a dropped folder with .env and a 21 MB file: the good ones go in, each refused one is named with its reason', () => {
  const r = addFiles(dir, [item('spec/a.md'), item('spec/.env', 'K=1'), item('spec/big.txt', 'x'.repeat(21 * 1024 * 1024)), item('spec/b.csv')]);
  expect(r.added).toEqual(['spec/a.md', 'spec/b.csv']);
  expect(r.refused.map(x => x.path)).toEqual(['spec/.env', 'spec/big.txt']);
  expect(r.refused[0]!.why).toMatch(/secret|\.env/);
  expect(r.refused[1]!.why).toMatch(/larger than 20 MB/);
  expect(existsSync(join(dir, 'files/spec/.env'))).toBe(false);
  expect(addFiles(dir, [{ path: 'ok.txt', bytes: new Uint8Array(MAX_FILE_BYTES) }]).added).toEqual(['ok.txt']);
});

test('a 19 MB file is added; a 21 MB file is refused with code size, naming 20 MB', () => {
  expect(addFiles(dir, [{ path: 'm.bin', bytes: new Uint8Array(19 * 1024 * 1024) }]).added).toEqual(['m.bin']);
  const r = addFiles(dir, [{ path: 'n.bin', bytes: new Uint8Array(21 * 1024 * 1024) }]);
  expect(r.refused.map(x => [x.code, x.why])).toEqual([['size', 'larger than 20 MB']]);
});

test('a path with .., absolute, an empty part or a NUL is refused and nothing is written outside files/', () => {
  const bad = ['../out.md', 'a/../../out.md', '/etc/out.md', 'a//b.md', 'a\0b.md', '', 'a/./b.md', 'C:/x.md', 'a\\b.md'];
  const r = addFiles(dir, bad.map(p => item(p)));
  expect(r.added).toEqual([]);
  expect(r.refused.length).toBe(bad.length);
  expect(readdirSync(dir)).toEqual([]);
  expect(readdirSync(home)).toEqual(['coffee']);
  expect(addFiles(dir, [item('x.md')], '../up').added).toEqual([]);
});

test('into puts the files in a folder', () => {
  expect(addFiles(dir, [item('a.md')], 'notes/more').added).toEqual(['notes/more/a.md']);
});

test('the same path is refused without replace, and replaced with it', () => {
  addFiles(dir, [item('a.md', 'one')]);
  const r = addFiles(dir, [item('a.md', 'two')]);
  expect(r.refused[0]!.why).toMatch(/exists/);
  expect(readFileSync(join(dir, 'files/a.md'), 'utf8')).toBe('one');
  expect(addFiles(dir, [item('a.md', 'two')], undefined, true).added).toEqual(['a.md']);
  expect(readFileSync(join(dir, 'files/a.md'), 'utf8')).toBe('two');
});

test('a name that differs only in case from an existing one is refused, even with replace', () => {
  addFiles(dir, [item('Notes/Menu.md', 'one')]);
  for (const p of ['notes/x.md', 'Notes/menu.md', 'NOTES/Menu.md']) {
    const r = addFiles(dir, [item(p)], undefined, true);
    expect(r.added).toEqual([]);
    expect(r.refused[0]!.why).toMatch(/case/);
  }
  expect(listFiles(dir).length).toBe(1);
});

test('a file where a folder is, or a folder where a file is, is refused', () => {
  addFiles(dir, [item('a.md'), item('d/b.md')]);
  expect(addFiles(dir, [item('a.md/x.md')]).refused.length).toBe(1);
  expect(addFiles(dir, [item('d')], undefined, true).refused.length).toBe(1);
});

test('a link inside files/ is never written through', () => {
  mkdirSync(join(dir, 'files'));
  const out = join(home, 'outside');
  mkdirSync(out);
  symlinkSync(out, join(dir, 'files/ln'));
  expect(addFiles(dir, [item('ln/x.md')]).refused.length).toBe(1);
  expect(readdirSync(out)).toEqual([]);
});

test('moveFile moves a file or a folder; the target must not exist', () => {
  addFiles(dir, [item('a.md'), item('d/b.md'), item('e/c.md')]);
  moveFile(dir, 'a.md', 'd/a.md');
  moveFile(dir, 'e', 'd/e');
  expect(existsSync(join(dir, 'files/d/e/c.md'))).toBe(true);
  expect(() => moveFile(dir, 'd/a.md', 'd/b.md')).toThrow(/exists/);
  expect(() => moveFile(dir, 'd/a.md', 'D/B.md')).toThrow(/case|exists/);
  expect(() => moveFile(dir, 'd', 'd/in/d')).toThrow(/itself/);
  expect(() => moveFile(dir, 'nope', 'x')).toThrow(/no nope/);
  expect(() => moveFile(dir, 'd/a.md', '../a.md')).toThrow(/\.\./);
  moveFile(dir, 'd/a.md', 'd/A.md');
  expect(names((listFiles(dir)[0] as any).children)).toContain('A.md');
});

test('removePath moves to <home>/.trash/<name>-files-<date>/<path>, twice the same day too', () => {
  addFiles(dir, [item('d/a.md', 'one')]);
  const at = removePath(dir, 'd/a.md', home);
  expect(at.startsWith(join(home, '.trash', 'coffee-files-'))).toBe(true);
  expect(at.endsWith('/d/a.md')).toBe(true);
  expect(readFileSync(at, 'utf8')).toBe('one');
  expect(listFiles(dir)[0]).toMatchObject({ name: 'd', count: 0 });
  addFiles(dir, [item('d/a.md', 'two')]);
  const again = removePath(dir, 'd', home);
  expect(again).not.toBe(at);
  expect(readFileSync(join(again, 'a.md'), 'utf8')).toBe('two');
  expect(() => removePath(dir, '../x', home)).toThrow();
  expect(() => removePath(dir, 'gone.md', home)).toThrow(/no gone/);
});

test('fileView gives text, HTML as Markdown, and a size for the rest', () => {
  addFiles(dir, [item('a.md', '# Hi'), item('b.html', '<h1>Title</h1><p>Body</p>'), { path: 'c.pdf', bytes: new Uint8Array(5) }, item('d.xlsx')]);
  expect(fileView(dir, 'a.md')).toEqual({ kind: 'text', md: '# Hi' });
  const h = fileView(dir, 'b.html');
  expect(h.kind === 'text' && h.md).toMatch(/Title/);
  expect(h.kind === 'text' && h.md).not.toContain('<h1>');
  expect(fileView(dir, 'c.pdf')).toEqual({ kind: 'binary', size: 5 });
  expect(fileView(dir, 'd.xlsx')).toEqual({ kind: 'binary', size: 1 });
  expect(() => fileView(dir, 'zz.md')).toThrow();
});

test('R6 a text file over 2 MB is shown as a download, as a big HTML file is', () => {
  const big = 'x,'.repeat(1024 * 1024 + 10);
  addFiles(dir, [item('big.csv', big), item('big.md', big)]);
  expect(fileView(dir, 'big.csv')).toEqual({ kind: 'binary', size: big.length });
  expect(fileView(dir, 'big.md')).toEqual({ kind: 'binary', size: big.length });
});

test('taskFiles takes the text files within the budget, keyed files/<path>; the rest are left by name', () => {
  addFiles(dir, [item('a.md', 'aaaa'), item('b.txt', 'bbbb'), item('c.pdf'), item('d/e.json', '{}')]);
  const r = taskFiles(dir, { files: 10, bytes: 1000 });
  expect([...r.files.keys()]).toEqual(['files/d/e.json', 'files/a.md', 'files/b.txt']);
  expect(r.left).toEqual(['c.pdf']);
  const small = taskFiles(dir, { files: 2, bytes: 1000 });
  expect(small.files.size).toBe(2);
  expect(small.left.length).toBe(2);
  expect(taskFiles(dir, { files: 10, bytes: 5 }).files.size).toBe(1);
});

test('a link in the middle of a path, or files/ itself being a link, is refused by add, move, remove and view', () => {
  const out = join(home, 'outside');
  mkdirSync(out);
  writeFileSync(join(out, 'x.md'), 'secret text');
  mkdirSync(join(dir, 'files'));
  symlinkSync(out, join(dir, 'files/ln'));
  addFiles(dir, [item('a.md')]);
  expect(() => fileView(dir, 'ln/x.md')).toThrow(/link/);
  expect(() => moveFile(dir, 'ln/x.md', 'x.md')).toThrow(/link/);
  expect(() => moveFile(dir, 'a.md', 'ln/a.md')).toThrow(/link/);
  expect(() => removePath(dir, 'ln/x.md', home)).toThrow(/link/);
  expect(() => fileSize(dir, 'ln/x.md')).toThrow(/link/);
  expect(readdirSync(out)).toEqual(['x.md']);
  // files/ itself a link
  const other = join(home, 'elsewhere');
  mkdirSync(other);
  const d2 = join(home, 'tea');
  mkdirSync(d2);
  symlinkSync(other, join(d2, 'files'));
  expect(addFiles(d2, [item('a.md')]).added).toEqual([]);
  expect(readdirSync(other)).toEqual([]);
  expect(() => fileView(d2, 'a.md')).toThrow(/link/);
});

test('composed and decomposed accents are one name: the second is refused, not a silent replace', () => {
  addFiles(dir, [item('caf\u00e9.md', 'one')]);
  const r = addFiles(dir, [item('cafe\u0301.md', 'two')], undefined, true);
  expect(r.added).toEqual([]);
  expect(r.refused[0]!.why).toMatch(/case|differ/);
  expect(readFileSync(join(dir, 'files/caf\u00e9.md'), 'utf8')).toBe('one');
  addFiles(dir, [item('b.md')]);
  expect(() => moveFile(dir, 'b.md', 'cafe\u0301.md')).toThrow(/exists|differ/);
});

test('a write that fails is that file refused, the others still go in, and no absolute path is said', () => {
  addFiles(dir, [item('ro/keep.md')]);
  chmodSync(join(dir, 'files/ro'), 0o555);
  try {
    const r = addFiles(dir, [item('ro/x.md'), item('ok.md')]);
    expect(r.added).toEqual(['ok.md']);
    expect(r.refused.length).toBe(1);
    expect(r.refused[0]!.why).toMatch(/could not be written/);
    expect(r.refused[0]!.why).not.toContain(home);
  } finally {
    chmodSync(join(dir, 'files/ro'), 0o755);
  }
});

test('a file where a folder is wanted is a readable refusal, never a raw error or an absolute path', () => {
  addFiles(dir, [item('a.md'), item('b.md')]);
  const r = addFiles(dir, [item('a.md/x.md')]);
  expect(r.refused[0]!.why).toMatch(/a\.md is a file, not a folder/);
  expect(r.refused[0]!.why).not.toMatch(/\/private|\/var|ENOTDIR/);
  expect(() => moveFile(dir, 'b.md', 'a.md/x.md')).toThrow(/a\.md is a file, not a folder/);
  expect(() => fileView(dir, 'a.md/x.md')).toThrow(/no a\.md\/x\.md/);
});

test('each refusal has a code beside its reason, for the page to say in its language', () => {
  addFiles(dir, [item('a.md'), item('d/x.md')]);
  symlinkSync(join(dir, 'files/d'), join(dir, 'files/ln'));
  const r = addFiles(dir, [
    item('../x.md'),
    item('big.txt', 'x'.repeat(21 * 1024 * 1024)),
    item('.env'),
    item('A.md'),
    item('a.md'),
    item('d'),
    item('a.md/y.md'),
    item('ln/z.md'),
  ]);
  expect(r.refused.map(x => [x.path, x.code])).toEqual([
    ['../x.md', 'path'],
    ['big.txt', 'size'],
    ['.env', 'secret'],
    ['A.md', 'case'],
    ['a.md', 'exists'],
    ['d', 'folder'],
    ['a.md/y.md', 'file'],
    ['ln/z.md', 'link'],
  ]);
});

test('the names of files not read are capped, the rest counted: in the files block, generate, scope and Discuss', async () => {
  for (let i = 1; i <= 25; i++) addFiles(dir, [item(`pics/p${String(i).padStart(2, '0')}.png`)]);
  const { filesBlock, leftNames, MAX_NAMES } = await import('../src/files.ts');
  expect(MAX_NAMES).toBe(20);
  const block = filesBlock(dir);
  expect(block).toContain('"files/pics/p20.png"');
  expect(block).not.toContain('p21.png');
  expect(block).toContain('and 5 more');
  const left = taskFiles(dir, { files: 40, bytes: 1024 }).left;
  expect(leftNames(left, n => `files/${n}`)).toEqual([...left.slice(0, 20).map(n => `files/${n}`), 'and 5 more']);
  const { firstMessage } = await import('../src/discuss/prompt.ts');
  const m = firstMessage(
    { id: 'd1', scope: null, decisions: [], session: null, rounds: 0 } as never,
    { md: '# D\n', version: 1, issues: [], comments: [] },
    'en',
    new Map(),
    { files: new Map(), left },
  );
  expect(m).toContain('and 5 more');
  expect(m).not.toContain('p21.png');
});

test('a 5 MB .html is named, not read, and neither taskFiles nor fileView converts it', () => {
  addFiles(dir, [{ path: 'page.html', bytes: new TextEncoder().encode('<p>' + 'word '.repeat(1_000_000) + '</p>') }, item('note.md', 'hi')]);
  const t0 = performance.now();
  const r = taskFiles(dir, { files: 40, bytes: 100 * 1024 });
  const v = fileView(dir, 'page.html');
  expect(performance.now() - t0).toBeLessThan(500);
  expect([...r.files.keys()]).toEqual(['files/note.md']);
  expect(r.left).toEqual(['page.html']);
  expect(v.kind).toBe('binary');
});

test('replace moves the file it replaces to the trash, as Remove does', () => {
  addFiles(dir, [item('d/a.md', 'old')]);
  const r = addFiles(dir, [item('a.md', 'new')], 'd', true, home);
  expect(r.added).toEqual(['d/a.md']);
  expect(readFileSync(join(dir, 'files/d/a.md'), 'utf8')).toBe('new');
  const bins = readdirSync(join(home, '.trash'));
  expect(bins).toHaveLength(1);
  expect(bins[0]).toMatch(/^coffee-files-/);
  expect(readFileSync(join(home, '.trash', bins[0]!, 'd/a.md'), 'utf8')).toBe('old');
});

/** Whether the temp folder tells a.md from A.md: only there can two names differ only in case. */
const caseSensitive = (() => {
  const t = mkdtempSync(join(tmpdir(), 'specfit-case-'));
  writeFileSync(join(t, 'a'), '');
  const yes = !existsSync(join(t, 'A'));
  rmSync(t, { recursive: true, force: true });
  return yes;
})();

test.skipIf(!caseSensitive)('a change of case onto a twin that differs only in case is refused, not an overwrite', () => {
  addFiles(dir, [item('a.md', 'lower')]);
  writeFileSync(join(dir, 'files', 'A.md'), 'upper');
  expect(() => moveFile(dir, 'a.md', 'A.md')).toThrow(/case/);
  expect(readFileSync(join(dir, 'files', 'A.md'), 'utf8')).toBe('upper');
});

test('a change of case alone still goes', () => {
  addFiles(dir, [item('a.md', 'x')]);
  moveFile(dir, 'a.md', 'A.md');
  expect(readdirSync(join(dir, 'files'))).toEqual(['A.md']);
});

test('the snapshots of referenced GitHub issues go first, as references/<name>.md, within the budget', () => {
  addFiles(dir, [{ path: 'a.md', bytes: Buffer.from('aaa') }]);
  addRef(dir, { url: 'https://github.com/acme/x/issues/3', kind: 'issue' });
  addRef(dir, { url: 'https://github.com/acme/x/pull/4', kind: 'issue' });
  mkdirSync(join(dir, 'source'), { recursive: true });
  writeFileSync(join(dir, 'source', 'github-acme--x-3.md'), '# Three');
  setIssueSnapshot(dir, 'https://github.com/acme/x/issues/3', { version: 1, source: 'source/github-acme--x-3.md' }, { title: 'Three', state: 'OPEN', comments: 0, at: '2026-12-22T00:00:00Z' });
  // The pull request has no snapshot yet, and one whose file is a link is not read.
  symlinkSync('/etc/hosts', join(dir, 'source', 'github-acme--x-4.md'));
  setIssueSnapshot(dir, 'https://github.com/acme/x/pull/4', { version: 1, source: 'source/github-acme--x-4.md' }, { title: 'Four', state: 'OPEN', comments: 0, at: '2026-12-22T00:00:00Z' });
  const r = taskFiles(dir, { files: 10, bytes: 1000 });
  expect([...r.files.keys()]).toEqual(['references/github-acme--x-3.md', 'files/a.md']);
  expect(Buffer.from(r.files.get('references/github-acme--x-3.md')!).toString()).toBe('# Three');
  expect([...taskFiles(dir, { files: 10, bytes: 5 }).files.keys()]).toEqual(['files/a.md']);
});
