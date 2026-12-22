// /api/refs on an open design: add, remove and mark references; design.md's References section follows.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';
import { at as pathAt, originOf } from './urls.ts';

const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
const fake = join(import.meta.dir, 'fake-agent.ts');
const PRD = 'https://acme.atlassian.net/wiki/spaces/X/pages/1/A';
const FIG = 'https://www.figma.com/design/AbC/B';

let root: string;
let dir: string;
let repo: string;
let server: { url: string; stop(): Promise<void> } | undefined;
const md = () => readFileSync(join(dir, 'design.md'), 'utf8');

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-refs-routes-')));
  dir = join(root, 'design', 'coffee');
  mkdirSync(dir, { recursive: true });
  cpSync(fixture, join(dir, 'design.md'));
  repo = join(root, 'booking-api');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  spawnSync('git', ['-C', repo, 'add', '-A']);
  spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'x']);
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** Confluence is never read here: a page cannot be reached. */
const offline = { read: async () => { throw new Error('offline in this test'); }, version: async () => { throw new Error('offline in this test'); } };
const start = () => (server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: offline }));
const get = async (path: string) => (await (await fetch(pathAt(server!.url, path))).json()) as any;
const send = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(pathAt(server!.url, path), { method, headers: { 'content-type': 'application/json', origin: originOf(server!.url) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as any) : null };
};

test('a page, a Figma file and a repo are listed, and written into design.md', async () => {
  start();
  expect((await send('POST', '/api/refs', { url: PRD, prd: true })).status).toBe(201);
  expect((await send('POST', '/api/refs', { url: FIG })).status).toBe(201);
  expect((await send('POST', '/api/refs', { repo })).status).toBe(201);
  const d = await get('/api/doc');
  expect(d.refs.pages).toEqual([{ url: PRD, kind: 'page', role: 'prd', follow: true }, { url: FIG, kind: 'figma', follow: false }]);
  expect(d.refs.repos).toEqual([{ folder: 'booking-api', branch: 'main' }]);
  expect(JSON.stringify(d)).not.toContain(repo);
  expect(md()).toContain(`- PRD: [acme.atlassian.net/…/1/A](${PRD})`);
  expect(md()).toContain(`- Figma: [www.figma.com/…/AbC/B](${FIG})`);
  expect(md()).toContain('- Repo: `booking-api` @ `main`');
  expect(d.history.at(-1).note).toBe('references');
});

test('marking, removing and a bad repo', async () => {
  start();
  await send('POST', '/api/refs', { url: PRD });
  expect(md()).toContain('- Page: ');
  expect((await send('PATCH', '/api/refs', { url: PRD, prd: true })).status).toBe(200);
  expect(md()).toContain('- PRD: ');
  expect((await send('DELETE', '/api/refs', { url: PRD })).status).toBe(200);
  expect(md()).not.toContain('specfit:references');
  expect((await get('/api/doc')).refs.pages).toEqual([]);
  const bad = await send('POST', '/api/refs', { repo: join(root, 'nope') });
  expect(bad.status).toBe(400);
  expect((await send('POST', '/api/refs', { url: 'ftp://x' })).status).toBe(400);
  expect((await send('DELETE', '/api/refs', { url: PRD })).status).toBe(404);
});

test('removing a repo', async () => {
  start();
  await send('POST', '/api/refs', { repo });
  expect((await send('DELETE', '/api/refs', { folder: 'booking-api', branch: 'main' })).status).toBe(200);
  expect((await get('/api/doc')).refs.repos).toEqual([]);
});

test('while a round runs, references cannot change: 409 and design.md as it was', async () => {
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=sleep', process.execPath, fake], loginHint: '' }, lang: 'en' }));
  start();
  await send('POST', '/api/comments', { target: 'erd:core#bookings', text: 'x' });
  expect((await send('POST', '/api/apply', {})).status).toBe(202);
  const before = md();
  const r = await send('POST', '/api/refs', { url: PRD });
  expect(r.status).toBe(409);
  expect(md()).toBe(before);
  expect((await get('/api/doc')).refs.pages).toEqual([]);
});

test('PATCH sets a role and whether a page is followed', async () => {
  start();
  await send('POST', '/api/refs', { url: PRD });
  await send('POST', '/api/refs', { url: FIG });
  expect((await send('PATCH', '/api/refs', { url: PRD, role: 'design' })).status).toBe(200);
  expect((await get('/api/doc')).refs.pages[0].role).toBe('design');
  expect(md()).toContain('- Design: ');
  expect((await send('PATCH', '/api/refs', { url: PRD, follow: false })).status).toBe(200);
  expect((await get('/api/doc')).refs.pages[0].follow).toBe(false);
});

test('PATCH refuses what cannot be: a Figma file followed or given a role, nothing to change, an unknown address', async () => {
  start();
  await send('POST', '/api/refs', { url: PRD });
  await send('POST', '/api/refs', { url: FIG });
  expect((await send('PATCH', '/api/refs', { url: FIG, follow: true })).status).toBe(400);
  expect((await send('PATCH', '/api/refs', { url: FIG, role: 'design' })).status).toBe(400);
  expect((await send('PATCH', '/api/refs', { url: PRD })).status).toBe(400);
  expect((await send('PATCH', '/api/refs', {})).status).toBe(400);
  expect((await send('PATCH', '/api/refs', { url: 'https://acme.atlassian.net/wiki/spaces/X/pages/9/Z', follow: true })).status).toBe(404);
  expect((await get('/api/doc')).refs.pages[1].role).toBeUndefined();
});

test('POST /api/refs/check answers 202, shows its results, and a second one while checking is 409', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<p>a</p>') }, images: 0, macros: [], version: 2, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => { await gate; return page; }, version: async () => 2 } });
  await send('POST', '/api/refs', { url: PRD }); // adding a page starts a check
  expect((await get('/api/doc')).refs.checking).toBe(true);
  expect((await send('POST', '/api/refs/check', {})).status).toBe(409);
  release();
  for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  const d = await get('/api/doc');
  expect(d.refs.checking).toBe(false);
  expect(d.refs.results).toEqual([{ url: PRD, state: 'baseline', version: 2 }]);
  expect(d.refs.pages[0].seen.version).toBe(2);
  expect((await send('POST', '/api/refs/check', { url: PRD })).status).toBe(202);
  for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  expect((await get('/api/doc')).refs.results).toEqual([{ url: PRD, state: 'same', version: 2 }]);
});

test('following a page again starts from the version on Confluence then, not the one it stopped at', async () => {
  let v = 2;
  const page = () => ({ title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from(`<p>a ${v}</p>`) }, images: 0, macros: [], version: v, design: null });
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => page(), version: async () => v } });
  const settled = async () => {
    for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  };
  await send('POST', '/api/refs', { url: PRD });
  await settled();
  await send('PATCH', '/api/refs', { url: PRD, follow: false });
  v = 5;
  expect((await send('PATCH', '/api/refs', { url: PRD, follow: true })).status).toBe(200);
  await settled();
  const ref = (await get('/api/doc')).refs.pages[0];
  expect(ref.follow).toBe(true);
  expect(ref.seen.version).toBe(5);
  expect(ref.latest).toBeUndefined();
  // Following a page that is followed already changes nothing.
  v = 7;
  await send('PATCH', '/api/refs', { url: PRD, follow: true });
  await settled();
  expect((await get('/api/doc')).refs.pages[0].seen.version).toBe(5);
});

test('a page followed again while a check runs is checked when it ends; design.md shows the versions with the next write', async () => {
  const B = 'https://acme.atlassian.net/wiki/spaces/X/pages/2/B';
  let gate: Promise<void> = Promise.resolve();
  let release!: () => void;
  const page = (a: string) => ({ title: 'P', input: { filename: `confluence-${/pages\/(\d+)/.exec(a)![1]}.html`, bytes: Buffer.from('<p>p</p>') }, images: 0, macros: [], version: 2, design: null });
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async a => { await gate; return page(a); }, version: async () => { await gate; return 3; } } });
  const settled = async () => {
    for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  };
  await send('POST', '/api/refs', { url: PRD });
  await settled();
  // The baseline check writes no design.md: the version it took in shows with the next write.
  expect(md()).not.toContain(`(${PRD}) · v2`);
  await send('POST', '/api/refs', { url: B });
  expect(md()).toContain(`(${PRD}) · v2`);
  await settled();
  await send('PATCH', '/api/refs', { url: B, follow: false });
  gate = new Promise<void>(r => (release = r));
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  const running = (await get('/api/doc')).refs;
  expect(running.checking).toBe(true);
  expect(running.total).toBe(1);
  expect((await send('PATCH', '/api/refs', { url: B, follow: true })).status).toBe(200);
  release();
  await Bun.sleep(50);
  await settled();
  const d = await get('/api/doc');
  const b = d.refs.pages.find((p: { url: string }) => p.url === B);
  expect(b.follow).toBe(true);
  expect(b.seen.version).toBe(2);
  // The check of B alone keeps what the check before found for the PRD.
  expect(d.refs.results).toEqual([{ url: PRD, state: 'updated', version: 3 }, { url: B, state: 'baseline', version: 2 }]);
  expect(md()).not.toContain(`(${B}) · v2`);
});

test('stopping the design stops a running check: nothing is written after it', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<p>a</p>') }, images: 0, macros: [], version: 2, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => { await gate; return page; }, version: async () => 2 } });
  await send('POST', '/api/refs', { url: PRD });
  const stopped = server.stop();
  release();
  await stopped;
  server = undefined;
  await Bun.sleep(100);
  expect(JSON.parse(readFileSync(join(dir, '.local.json'), 'utf8')).refs[0].seen).toBeUndefined();
  expect(() => readFileSync(join(dir, 'source', 'confluence-1-v2.html'))).toThrow();
});

test('POST /api/refs/review answers 202 and runs as the round; a second one is 409; no update is 400, no reference 404', async () => {
  const { addRef, setSeen } = await import('../src/refs.ts');
  const OTHER = 'https://acme.atlassian.net/wiki/spaces/X/pages/2/B';
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'confluence-1-v2.html'), '<h1>A</h1>\n<p>Bookings need a name and an email.</p>');
  addRef(dir, { url: PRD, kind: 'page', role: 'prd' });
  setSeen(dir, PRD, { version: 2, source: 'source/confluence-1-v2.html' }, 3);
  addRef(dir, { url: OTHER, kind: 'page' });
  setSeen(dir, OTHER, { version: 1, source: 'source/confluence-1-v2.html' });
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=review', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<h1>A</h1>\n<p>Bookings need a name, an email and a phone.</p>') }, images: 0, macros: [], version: 3, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => { await gate; return page; }, version: async () => 3 } });
  expect((await send('POST', '/api/refs/review', { url: OTHER })).status).toBe(400);
  expect((await send('POST', '/api/refs/review', { url: 'https://acme.atlassian.net/wiki/spaces/X/pages/9/Z' })).status).toBe(404);
  expect((await send('POST', '/api/refs/review', { url: PRD })).status).toBe(202);
  expect((await get('/api/doc')).review).toMatchObject({ url: PRD });
  expect((await send('POST', '/api/refs/review', { url: PRD })).status).toBe(409);
  release();
  for (let i = 0; i < 200 && (await get('/api/doc')).review; i++) await Bun.sleep(25);
  const d = await get('/api/doc');
  expect(d.review).toBeNull();
  expect(d.refs.pages[0].seen).toEqual({ version: 3, source: 'source/confluence-1-v3.html' });
  expect(d.refs.pages[0].latest).toBeUndefined();
  expect(d.doc.comments.filter((c: any) => c.status === 'open').length).toBe(1);
  // One version: the review's comment and the References line with the version now seen, together.
  await Bun.sleep(100);
  const after = await get('/api/doc');
  expect(after.history.length).toBe(d.history.length);
  expect(after.history.at(-1).note).toBe('review');
  expect(md()).toContain(`(${PRD}) · v3`);
  expect(md()).toContain('To confirm: the upstream page now asks for a phone');
});

test('PATCH role design marks a page Design, and role null makes it a plain page again', async () => {
  start();
  await send('POST', '/api/refs', { url: PRD });
  expect((await send('PATCH', '/api/refs', { url: PRD, role: 'design' })).status).toBe(200);
  expect(md()).toContain('- Design: ');
  expect((await send('PATCH', '/api/refs', { url: PRD, role: null })).status).toBe(200);
  expect((await get('/api/doc')).refs.pages[0].role).toBeUndefined();
  expect(md()).toContain('- Page: ');
});

test('a busy answer from Review changes and Check carries code busy', async () => {
  const { addRef, setSeen } = await import('../src/refs.ts');
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'confluence-1-v2.html'), '<p>a</p>');
  addRef(dir, { url: PRD, kind: 'page' });
  setSeen(dir, PRD, { version: 2, source: 'source/confluence-1-v2.html' }, 3);
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=sleep', process.execPath, fake], loginHint: '' }, lang: 'en' }));
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => { throw new Error('not read here'); }, version: async () => { await gate; return 3; } } });
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  const again = await send('POST', '/api/refs/check', {});
  expect(again.status).toBe(409);
  expect(again.body.code).toBe('busy');
  release();
  await send('POST', '/api/comments', { target: 'erd:core#bookings', text: 'x' });
  expect((await send('POST', '/api/apply', {})).status).toBe(202);
  const review = await send('POST', '/api/refs/review', { url: PRD });
  expect(review.status).toBe(409);
  expect(review.body.code).toBe('busy');
});

test('a check of one page keeps what the last check found for the others', async () => {
  const B = 'https://acme.atlassian.net/wiki/spaces/X/pages/2/B';
  const page = (a: string) => ({ title: 'P', input: { filename: `confluence-${/pages\/(\d+)/.exec(a)![1]}.html`, bytes: Buffer.from('<p>p</p>') }, images: 0, macros: [], version: 2, design: null });
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async a => page(a), version: async a => (a === B ? 4 : 2) } });
  const settled = async () => {
    for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  };
  await send('POST', '/api/refs', { url: PRD });
  await settled();
  await send('POST', '/api/refs', { url: B });
  await settled();
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  await settled();
  expect((await get('/api/doc')).refs.results).toEqual([{ url: PRD, state: 'same', version: 2 }, { url: B, state: 'updated', version: 4 }]);
  expect((await send('POST', '/api/refs/check', { url: PRD })).status).toBe(202);
  await settled();
  const r = (await get('/api/doc')).refs;
  expect(r.results).toContainEqual({ url: B, state: 'updated', version: 4 });
  expect(r.results).toContainEqual({ url: PRD, state: 'same', version: 2 });
});

test('a page no longer followed while it is read is not reported as failed', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<p>a</p>') }, images: 0, macros: [], version: 2, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => { await gate; return page; }, version: async () => 2 } });
  await send('POST', '/api/refs', { url: PRD }); // starts a check, held at the read
  expect((await send('PATCH', '/api/refs', { url: PRD, follow: false })).status).toBe(200);
  release();
  for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  expect((await get('/api/doc')).refs.results).toEqual([]);
});

test("a first baseline writes no version of design.md: the References line catches up with the next write", async () => {
  const { addRef, referencesMarkdown, readRefs, withReferences } = await import('../src/refs.ts');
  addRef(dir, { url: PRD, kind: 'page' });
  // A design from before versions were kept: its References line is right for what it knew.
  writeFileSync(join(dir, 'design.md'), withReferences(md(), referencesMarkdown(readRefs(dir), [])));
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<p>a</p>') }, images: 0, macros: [], version: 2, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => page, version: async () => 2 } });
  const before = await get('/api/doc');
  const text = md();
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  await Bun.sleep(100);
  const after = await get('/api/doc');
  expect(after.refs.pages[0].seen.version).toBe(2);
  expect(after.history.length).toBe(before.history.length);
  expect(md()).toBe(text);
});

test('a baseline taken during a round rides the round: one version, with the References line', async () => {
  const { addRef, referencesMarkdown, readRefs, withReferences } = await import('../src/refs.ts');
  addRef(dir, { url: PRD, kind: 'page' });
  writeFileSync(join(dir, 'design.md'), withReferences(md(), referencesMarkdown(readRefs(dir), [])));
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=happy', 'FAKE_HOLD=1200', process.execPath, fake], loginHint: '' }, lang: 'en' }));
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<p>a</p>') }, images: 0, macros: [], version: 2, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => page, version: async () => 2 } });
  await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: 'x' });
  expect((await send('POST', '/api/apply', {})).status).toBe(202);
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  for (let i = 0; i < 200 && (await get('/api/doc')).apply; i++) await Bun.sleep(25);
  await Bun.sleep(150);
  const d = await get('/api/doc');
  expect(d.refs.pages[0].seen.version).toBe(2);
  expect(d.history.at(-1).note).not.toBe('references');
  expect(md()).toContain(`(${PRD}) · v2`);
});

test('R2 undo past a reference change, then a check and a failed review: no version is written, and redo still works', async () => {
  const { addRef, setSeen } = await import('../src/refs.ts');
  addRef(dir, { url: PRD, kind: 'page' });
  setSeen(dir, PRD, { version: 1, source: 'source/confluence-1-v1.html' }, 2);
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=review', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  start();
  await send('POST', '/api/refs', { url: FIG });
  expect(md()).toContain(FIG);
  const before = (await get('/api/doc')).history.map((h: any) => h.note);
  expect((await send('POST', '/api/undo')).status).toBe(200);
  const undone = (await get('/api/doc')).version;
  expect(md()).not.toContain(FIG);
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  for (let i = 0; i < 200 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(25);
  // A review that fails (Confluence cannot be read) ends as one that succeeds does.
  expect((await send('POST', '/api/refs/review', { url: PRD })).status).toBe(202);
  for (let i = 0; i < 200 && (await get('/api/doc')).review; i++) await Bun.sleep(25);
  await Bun.sleep(150);
  const d = await get('/api/doc');
  expect(d.history.map((h: any) => h.note)).toEqual(before);
  expect(d.version).toBe(undone);
  expect(md()).not.toContain(FIG);
  expect((await send('POST', '/api/redo')).status).toBe(200);
  expect(md()).toContain(FIG);
});

test('R3 a check that finds an update during an apply round: the round is one version, and the page diffs against it', async () => {
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'confluence-1-v1.html'), '<h1>A</h1>');
  writeFileSync(join(dir, '.local.json'), JSON.stringify({ refs: [{ url: PRD, kind: 'page', follow: true, seen: { version: 1, source: 'source/confluence-1-v1.html' } }] }));
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=comment-meanwhile', 'FAKE_WAIT=1500', process.execPath, fake], loginHint: 'x' }, lang: 'en' }));
  const pages = { read: async () => { throw new Error('no'); }, version: async () => { await Bun.sleep(300); return 2; } };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages });
  await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: 'retry' });
  const v0 = (await get('/api/doc')).version;
  expect((await send('POST', '/api/apply')).status).toBe(202);
  expect((await send('POST', '/api/refs/check', {})).status).toBe(202);
  for (let i = 0; i < 200 && (await get('/api/doc')).apply; i++) await Bun.sleep(25);
  await Bun.sleep(300);
  const d = await get('/api/doc');
  expect(d.refs.pages[0].latest).toBe(2);
  expect(d.version).toBe(v0 + 1);
  expect(d.history.at(-1).note).not.toBe('references');
  expect(Object.keys(d.diff)).toContain('sequence:booking#m4');
});

test('N2 after an undo, a review that adds no comment writes no version: redo still works, and the line waits for the next write', async () => {
  const { addRef, setSeen } = await import('../src/refs.ts');
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'confluence-1-v1.html'), '<h1>A</h1><p>Same.</p>');
  addRef(dir, { url: PRD, kind: 'page' });
  setSeen(dir, PRD, { version: 1, source: 'source/confluence-1-v1.html' }, 2);
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=review', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  // Version 2 has the very same text: nothing for the agent to review.
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<h1>A</h1><p>Same.</p>') }, images: 0, macros: [], version: 2, design: null };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: { read: async () => page, version: async () => 2 } });
  await send('POST', '/api/refs', { url: FIG });
  const before = (await get('/api/doc')).history.map((h: any) => h.note);
  expect((await send('POST', '/api/undo')).status).toBe(200);
  const undone = (await get('/api/doc')).version;
  expect((await send('POST', '/api/refs/review', { url: PRD })).status).toBe(202);
  for (let i = 0; i < 200 && (await get('/api/doc')).review; i++) await Bun.sleep(25);
  await Bun.sleep(150);
  const d = await get('/api/doc');
  expect(d.refs.pages.find((p: any) => p.url === PRD).seen.version).toBe(2);
  expect(d.history.map((h: any) => h.note)).toEqual(before);
  expect(d.version).toBe(undone);
  expect((await send('POST', '/api/redo')).status).toBe(200);
  expect(md()).toContain(FIG);
});

test('a GitHub issue is read with gh, viewed as its snapshot, and read again on its own; a link is only a link', async () => {
  const ISSUE = 'https://github.com/acme/x/issues/3';
  const JIRA = 'https://acme.atlassian.net/browse/EX-1';
  let state = 'OPEN';
  const issues = { read: async (url: string) => ({ url, repo: 'acme/x', number: 3, pull: false, title: 'Phone', state, author: 'mei', labels: [], body: 'Add it.', comments: [] }) };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: offline, issues });
  expect((await send('POST', '/api/refs', { url: ISSUE })).status).toBe(201);
  expect((await send('POST', '/api/refs', { url: JIRA })).status).toBe(201);
  const settled = async () => {
    for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
    return (await get('/api/doc')).refs;
  };
  let refs = await settled();
  expect(refs.pages.map((p: any) => [p.kind, p.follow])).toEqual([['issue', true], ['link', false]]);
  expect(refs.pages[0].issue).toMatchObject({ title: 'Phone', state: 'OPEN', comments: 0 });
  expect(md()).toContain(`- Issue: [github.com/…/issues/3](${ISSUE})`);
  expect(md()).toContain(`- Link: [acme.atlassian.net/browse/EX-1](${JIRA})`);
  const v = await get(`/api/refs/view?url=${encodeURIComponent(ISSUE)}`);
  expect(v.md).toContain('# Phone');
  expect(v.version).toBe(1);
  expect(typeof v.at).toBe('string');
  state = 'CLOSED';
  expect((await send('POST', '/api/refs/check', { url: ISSUE })).status).toBe(202);
  refs = await settled();
  expect(refs.results).toEqual([{ url: ISSUE, state: 'updated', version: 2 }]);
  expect(refs.pages[0].issue.state).toBe('CLOSED');
  expect((await send('PATCH', '/api/refs', { url: ISSUE, role: 'prd' })).status).toBe(400);
  expect((await send('PATCH', '/api/refs', { url: JIRA, follow: true })).status).toBe(400);
  // A PRD not on Confluence is still a page, as before.
  expect((await send('POST', '/api/refs', { url: 'https://docs.example.com/prd', prd: true })).status).toBe(201);
  expect((await settled()).pages[2]).toMatchObject({ kind: 'page', role: 'prd' });
});

test('GET /api/context names what a round hands the agent: issue snapshots first, then the text files', async () => {
  const ISSUE = 'https://github.com/acme/x/issues/3';
  const issues = { read: async (url: string) => ({ url, repo: 'acme/x', number: 3, pull: false, title: 'Phone', state: 'OPEN', author: 'mei', labels: [], body: 'Add it.', comments: [] }) };
  mkdirSync(join(dir, 'files'), { recursive: true });
  writeFileSync(join(dir, 'files', 'a.md'), 'aaa');
  writeFileSync(join(dir, 'files', 'b.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1]));
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: offline, issues });
  await send('POST', '/api/refs', { url: ISSUE });
  for (let i = 0; i < 100 && (await get('/api/doc')).refs.checking; i++) await Bun.sleep(20);
  const c = await get('/api/context');
  expect(c.read).toEqual(['references/github-acme--x-3.md', 'files/a.md']);
  expect(c.budget).toBe(100 * 1024);
  expect(c.bytes).toBeGreaterThan(3);
});

test('an issue is kept by its one address, and Read again during a check waits for it instead of failing', async () => {
  let release = () => {};
  const held = new Promise<void>(r => (release = r));
  const issues = { read: async (url: string) => {
    await held;
    return { url, repo: 'acme/x', number: 5, pull: true, title: 'Waitlist', state: 'OPEN', author: 'mei', labels: [], body: '', comments: [] };
  } };
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: offline, issues });
  expect((await send('POST', '/api/refs', { url: 'https://www.github.com/acme/x/pull/5/files' })).status).toBe(201);
  expect((await send('POST', '/api/refs', { url: 'https://github.com/acme/x/pull/5' })).status).toBe(201);
  expect((await get('/api/doc')).refs.pages.map((p: any) => p.url)).toEqual(['https://github.com/acme/x/pull/5']);
  expect((await send('POST', '/api/refs/check', { url: 'https://github.com/acme/x/pull/5' })).status).toBe(202);
  expect((await send('POST', '/api/refs/check', {})).status).toBe(409);
  release();
});
