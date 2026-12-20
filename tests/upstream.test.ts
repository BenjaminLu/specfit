// Checking the followed pages for new versions (src/upstream.ts), with a fake Pages: never Confluence.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '../src/confluence.ts';
import { addRef, readRefs, setFollow, setSeen } from '../src/refs.ts';
import type { AgentConfig } from '../src/agent.ts';
import { sourceMacro } from '../src/source-macro.ts';
import { DesignStore } from '../src/store.ts';
import { changeText, checkRefs, reviewUpstream, type Pages } from '../src/upstream.ts';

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
  expect(ref.seen!.name).toBe('coffee');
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

test('a throwing `after` does not stop the other pages', async () => {
  addRef(dir, { url: A, kind: 'page' });
  addRef(dir, { url: B, kind: 'page' });
  const heard: string[] = [];
  const r = await checkRefs(dir, fakePages({ [A]: 1, [B]: 2 }), undefined, x => {
    heard.push(x.url);
    throw new Error('listener broke');
  });
  expect(heard).toEqual([A, B]);
  expect(readRefs(dir).map(x => x.seen?.version)).toEqual([1, 2]);
  expect(r.map(x => x.state)).toEqual(['baseline', 'baseline']);
});

test('a page removed or unfollowed while it is read is not reported (it is not followed), and no source is left', async () => {
  addRef(dir, { url: A, kind: 'page' });
  const pages: Pages = { read: async a => { setFollow(dir, a, false); return pageOf('11', 1); }, version: async () => 1 };
  const r = await checkRefs(dir, pages);
  expect(r).toEqual([]);
  expect(readRefs(dir)[0]!.seen).toBeUndefined();
  expect(existsSync(join(dir, 'source'))).toBe(false);
});

test('an aborted check writes nothing and reports nothing more', async () => {
  addRef(dir, { url: A, kind: 'page' });
  addRef(dir, { url: B, kind: 'page' });
  const ctl = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const pages: Pages = { read: async a => { await gate; return pageOf(idOf(a), 1); }, version: async () => 1 };
  const run = checkRefs(dir, pages, undefined, undefined, ctl.signal);
  ctl.abort();
  release();
  expect(await run).toEqual([]);
  expect(readRefs(dir).every(x => !x.seen)).toBe(true);
  expect(existsSync(join(dir, 'source'))).toBe(false);
});

test('the source kept is the one saveSource wrote, named by the real page reader', async () => {
  const { pageHtml, parsePageUrl } = await import('../src/confluence.ts');
  addRef(dir, { url: A, kind: 'page' });
  const pages: Pages = { read: async a => pageHtml(parsePageUrl(a), 'A', '<p>x</p>', null), version: async () => 4 };
  await checkRefs(dir, pages);
  expect(readRefs(dir)[0]!.seen).toEqual({ version: 4, source: 'source/confluence-11-v4.html' });
  expect(existsSync(join(dir, 'source', 'confluence-11-v4.html'))).toBe(true);
});

// ---------- reviewing a change ----------

const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
const fake = join(import.meta.dir, 'fake-agent.ts');
const cfg = (): AgentConfig => ({ agent: { command: [process.execPath, fake], loginHint: 'fake login' }, lang: 'en' });
const upstreamMd = readFileSync(fixture, 'utf8');
const withPhone = upstreamMd
  .replace('required: [class_id, name, email]', 'required: [class_id, name, email, phone]')
  .replace('                email: { type: string, format: email, example: ming@example.com }\n      responses:', '                email: { type: string, format: email, example: ming@example.com }\n                phone: { type: string }\n      responses:');
/** A Specfit design exported to Confluence: its source macro holds design.md. */
const designPage = (version: number, design: number, md: string): Page => ({
  title: 'Upstream coffee',
  input: { filename: 'confluence-11.html', bytes: Buffer.from(`<h1>Upstream coffee</h1>${sourceMacro('coffee', design, md, 'en')}`) },
  images: 0,
  macros: [],
  version,
  design: { name: 'coffee', version: design, md },
});
const pagesOf = (page: () => Page): Pages => ({ read: async () => page(), version: async () => page().version! });

test('changeText of two designs names the changed elements', () => {
  const text = changeText({ md: upstreamMd, design: true }, { md: withPhone, design: true });
  expect(text.split('\n')).toHaveLength(1);
  expect(text).toStartWith('~ openapi:api#postBookings: ');
  expect(text).toContain('bodySchema.required += phone');
  expect(text).not.toContain('erd:core');
  expect(changeText({ md: upstreamMd, design: true }, { md: upstreamMd, design: true })).toBe('');
});

test('changeText of two documents is a unified diff with 3 lines of context', () => {
  const old = ['# A', '1', '2', '3', '4', '5', 'old line', '6', '7', '8', '9'].join('\n');
  const now = old.replace('old line', 'new line');
  const text = changeText({ md: old, design: false }, { md: now, design: false });
  expect(text).toContain('@@ -4,7 +4,7 @@');
  expect(text).toContain('-old line\n+new line');
  expect(text).toContain(' 3\n 4\n 5\n');
  expect(text).not.toContain(' 2\n');
});

describe('reviewUpstream', () => {
  let record: string;
  beforeEach(async () => {
    cpSync(fixture, join(dir, 'design.md'));
    record = join(mkdtempSync(join(tmpdir(), 'specfit-prompt-')), 'prompt.txt');
    process.env.FAKE_RECORD = record;
    addRef(dir, { url: A, kind: 'page' });
    await checkRefs(dir, pagesOf(() => designPage(3, 7, upstreamMd)));
    await checkRefs(dir, pagesOf(() => designPage(5, 8, withPhone)));
  });
  afterEach(() => {
    for (const k of ['FAKE_AGENT', 'FAKE_RECORD', 'FAKE_EDITS']) delete process.env[k];
  });

  test('review adds the comment, saves the new source, and moves seen to latest', async () => {
    process.env.FAKE_AGENT = 'review';
    const before = new DesignStore(dir).read().version;
    const r = await reviewUpstream(dir, cfg(), A, pagesOf(() => designPage(5, 8, withPhone)), { lang: 'en' });
    expect(r).toEqual({ ok: true, version: before + 1, added: 1 });
    const doc = new DesignStore(dir).read().doc;
    expect(doc.comments.map(c => [c.status, c.target, c.text.startsWith('To confirm: ')])).toEqual([['open', ['openapi:api#postBookings'], true]]);
    expect(new DesignStore(dir).history().at(-1)!.note).toBe('review');
    // The same version shows the version now seen in the References section.
    expect(new DesignStore(dir).history()).toHaveLength(before + 1);
    expect(new DesignStore(dir).read().md).toContain(`(${A}) · v5`);
    const ref = readRefs(dir)[0]!;
    expect(ref.seen).toEqual({ version: 5, source: 'source/confluence-11-v5.html', design: 8, name: 'coffee' });
    expect(ref.latest).toBeUndefined();
    expect(readFileSync(join(dir, 'source', 'confluence-11-v5.html'), 'utf8')).toContain('phone');
    const prompt = readFileSync(record, 'utf8');
    expect(prompt).toContain('~ openapi:api#postBookings: ');
    expect(prompt).toContain('bodySchema.required += phone');
    expect(prompt).toContain('Upstream coffee');
    expect(prompt).toContain('To confirm: ');
  });

  test('a round that adds nothing succeeds with added 0, makes no version, and seen still moves', async () => {
    process.env.FAKE_AGENT = 'import-nothing';
    const before = new DesignStore(dir).read().version;
    const r = await reviewUpstream(dir, cfg(), A, pagesOf(() => designPage(5, 8, withPhone)), { lang: 'en' });
    expect(r).toEqual({ ok: true, version: null, added: 0 });
    expect(new DesignStore(dir).read().version).toBe(before);
    expect(readRefs(dir)[0]!.seen!.version).toBe(5);
  });

  test('a refused round leaves seen where it was', async () => {
    process.env.FAKE_AGENT = 'replace';
    process.env.FAKE_EDITS = JSON.stringify([['付款、候補名單與取消預約不在這一版。', '付款不在這一版。']]);
    const before = new DesignStore(dir).read();
    const r = await reviewUpstream(dir, cfg(), A, pagesOf(() => designPage(5, 8, withPhone)), { lang: 'en' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.detail).toContain('outside its comments');
    expect(new DesignStore(dir).read().md).toBe(before.md);
    const ref = readRefs(dir)[0]!;
    expect(ref.seen).toEqual({ version: 3, source: 'source/confluence-11-v3.html', design: 7, name: 'coffee' });
    expect(ref.latest).toBe(5);
    expect(existsSync(join(dir, 'source', 'confluence-11-v5.html'))).toBe(false);
  });

  test('a page with no newer version is not reviewed', async () => {
    setSeen(dir, A, readRefs(dir)[0]!.seen!, null);
    const r = await reviewUpstream(dir, cfg(), A, pagesOf(() => designPage(5, 8, withPhone)), { lang: 'en' });
    expect(r).toMatchObject({ ok: false, reason: 'contract' });
  });
});
