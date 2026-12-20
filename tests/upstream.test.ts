// Checking the followed pages for new versions (src/upstream.ts), with a fake Pages: never Confluence.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '../src/confluence.ts';
import { addRef, readRefs, setFollow, setSeen } from '../src/refs.ts';
import { checkRefs, type Pages } from '../src/upstream.ts';

const A = 'https://acme.atlassian.net/wiki/spaces/X/pages/11/A';
const B = 'https://acme.atlassian.net/wiki/spaces/X/pages/22/B';
const FIG = 'https://www.figma.com/design/AbC/B';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-upstream-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pageOf = (id: string, version: number, design: Page['design'] = null): Page => ({ title: id, input: { filename: `confluence-${id}.html`, bytes: Buffer.from(`<p>${id} v${version}</p>`) }, images: 0, macros: [], version, design });
const idOf = (a: string) => /pages\/(\d+)/.exec(a)![1]!;
const fakePages = (versions: Record<string, number>, design: Record<string, Page['design']> = {}, fail: string[] = []): Pages => ({
  read: async a => {
    if (fail.includes(a)) throw new Error('needs a login');
    return pageOf(idOf(a), versions[a]!, design[a] ?? null);
  },
  version: async a => {
    if (fail.includes(a)) throw new Error('needs a login');
    return versions[a]!;
  },
});

test('first check reads the page and sets the baseline', async () => {
  addRef(dir, { url: A, kind: 'page' });
  const r = await checkRefs(dir, fakePages({ [A]: 3 }));
  expect(r).toEqual([{ url: A, state: 'baseline', version: 3 }]);
  expect(readRefs(dir)[0]!.seen).toEqual({ version: 3, source: 'source/confluence-11-v3.html' });
  expect(readFileSync(join(dir, 'source', 'confluence-11-v3.html'), 'utf8')).toContain('11 v3');
});

test('a Specfit design becomes role design, and its version is seen', async () => {
  addRef(dir, { url: A, kind: 'page' });
  await checkRefs(dir, fakePages({ [A]: 3 }, { [A]: { name: 'coffee', version: 7, md: null } }));
  const ref = readRefs(dir)[0]!;
  expect(ref.role).toBe('design');
  expect(ref.seen!.design).toBe(7);
});

test('a page with a role keeps it when it is a design', async () => {
  addRef(dir, { url: A, kind: 'page', role: 'prd' });
  await checkRefs(dir, fakePages({ [A]: 3 }, { [A]: { name: 'coffee', version: 7, md: null } }));
  expect(readRefs(dir)[0]!.role).toBe('prd');
});

test('a newer version marks latest and changes nothing else', async () => {
  addRef(dir, { url: A, kind: 'page' });
  await checkRefs(dir, fakePages({ [A]: 3 }));
  const r = await checkRefs(dir, fakePages({ [A]: 5 }));
  expect(r).toEqual([{ url: A, state: 'updated', version: 5 }]);
  const ref = readRefs(dir)[0]!;
  expect(ref.latest).toBe(5);
  expect(ref.seen).toEqual({ version: 3, source: 'source/confluence-11-v3.html' });
  expect(existsSync(join(dir, 'source', 'confluence-11-v5.html'))).toBe(false);
  expect((await checkRefs(dir, fakePages({ [A]: 3 })))[0]!.state).toBe('same');
});

test('a page that fails says why and the others still check', async () => {
  addRef(dir, { url: A, kind: 'page' });
  addRef(dir, { url: B, kind: 'page' });
  const r = await checkRefs(dir, fakePages({ [A]: 1, [B]: 2 }, {}, [A]));
  expect(r).toEqual([{ url: A, state: 'failed', error: 'needs a login' }, { url: B, state: 'baseline', version: 2 }]);
  expect(readRefs(dir)[0]!.seen).toBeUndefined();
});

test('not followed and Figma are skipped; `only` limits the check', async () => {
  addRef(dir, { url: A, kind: 'page' });
  addRef(dir, { url: B, kind: 'page' });
  addRef(dir, { url: FIG, kind: 'figma' });
  setFollow(dir, A, false);
  expect((await checkRefs(dir, fakePages({ [A]: 1, [B]: 2 }))).map(x => x.url)).toEqual([B]);
  setFollow(dir, A, true);
  setSeen(dir, B, null);
  expect((await checkRefs(dir, fakePages({ [A]: 1, [B]: 2 }), A)).map(x => x.url)).toEqual([A]);
});

test('a page that is not on Confluence fails with its message', async () => {
  addRef(dir, { url: 'https://example.com/prd', kind: 'page' });
  const r = await checkRefs(dir, { read: async () => { throw new Error('only Confluence pages'); }, version: async () => 1 });
  expect(r[0]).toMatchObject({ state: 'failed', error: 'only Confluence pages' });
});
