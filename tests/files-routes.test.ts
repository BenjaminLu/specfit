// /api/files on an open design: list, add (files and folders, multipart), move, remove, view, download.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';
import { at as pathAt, originOf } from './urls.ts';

const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
const fake = join(import.meta.dir, 'fake-agent.ts');
const PRD = 'https://acme.atlassian.net/wiki/spaces/X/pages/1/A';

let root: string;
let dir: string;
let server: { url: string; stop(): Promise<void> } | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-files-routes-')));
  dir = join(root, 'design', 'coffee');
  mkdirSync(dir, { recursive: true });
  cpSync(fixture, join(dir, 'design.md'));
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

const offline = { read: async () => { throw new Error('offline in this test'); }, version: async () => { throw new Error('offline in this test'); } };
const start = () => (server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, pages: offline }));
const url = (p: string) => pathAt(server!.url, p);
const send = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(url(path), { method, headers: { 'content-type': 'application/json', origin: originOf(server!.url) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as any) : null };
};
const upload = async (parts: [string, string][], fields: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [name, data] of parts) form.append('file', new File([data], name));
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const r = await fetch(url('/api/files'), { method: 'POST', headers: { origin: originOf(server!.url) }, body: form });
  return { status: r.status, body: (await r.json()) as any };
};

async function events() {
  const ac = new AbortController();
  const res = await fetch(url('/api/events'), { signal: ac.signal });
  const got: { event: string; data: any }[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(chunk)?.[1];
          const data = /^data: (.*)$/m.exec(chunk)?.[1];
          if (event) got.push({ event, data: data ? JSON.parse(data) : null });
        }
      }
    } catch {
      // aborted
    }
  })();
  const until = async (event: string) => {
    for (let i = 0; i < 400 && !got.some(e => e.event === event); i++) await Bun.sleep(25);
    const e = got.find(x => x.event === event);
    if (!e) throw new Error(`no ${event}`);
    return e;
  };
  return { until, close: () => ac.abort() };
}

test('a folder dropped as multipart keeps its structure; the .env inside is refused by name, the rest added', async () => {
  start();
  const sub = await events();
  const r = await upload([['notes/a.md', '# A'], ['notes/.env', 'K=1'], ['notes/deep/b.csv', 'a,b']]);
  expect(r.status).toBe(201);
  expect(r.body.added).toEqual(['notes/a.md', 'notes/deep/b.csv']);
  expect(r.body.refused).toEqual([{ path: 'notes/.env', why: expect.stringMatching(/secret|\.env/), code: 'secret' }]);
  expect(r.body.tree[0]).toMatchObject({ type: 'dir', name: 'notes', count: 2 });
  expect(readFileSync(join(dir, 'files/notes/a.md'), 'utf8')).toBe('# A');
  expect((await sub.until('files:changed')).data.tree[0].name).toBe('notes');
  sub.close();
  const list = await (await fetch(url('/api/files'))).json();
  expect(list.tree).toEqual(r.body.tree);
});

test('into and replace come with the form; a part that tries to leave files/ is refused and nothing is written', async () => {
  start();
  await upload([['a.md', 'one']]);
  expect((await upload([['a.md', 'two']], { into: 'notes' })).body.added).toEqual(['notes/a.md']);
  expect((await upload([['a.md', 'two']])).body.refused.length).toBe(1);
  expect((await upload([['a.md', 'two']], { replace: '1' })).body.added).toEqual(['a.md']);
  const r = await upload([['../../out.md', 'x'], ['/abs.md', 'x']]);
  expect(r.body.added).toEqual([]);
  expect(r.body.refused.length).toBe(2);
  expect(existsSync(join(root, 'out.md'))).toBe(false);
  expect(readdirSync(join(dir, 'files')).sort()).toEqual(['a.md', 'notes']);
});

test('a body that is not a form is 400', async () => {
  start();
  expect((await send('POST', '/api/files', {})).status).toBe(400);
});

test('PATCH moves, DELETE sends to the trash; both broadcast and say what is wrong', async () => {
  start();
  await upload([['a.md', 'one'], ['d/b.md', 'two']]);
  const sub = await events();
  const mv = await send('PATCH', '/api/files', { from: 'a.md', to: 'd/a.md' });
  expect(mv.status).toBe(200);
  expect(mv.body.tree[0].children.map((c: any) => c.name)).toEqual(['a.md', 'b.md']);
  await sub.until('files:changed');
  expect((await send('PATCH', '/api/files', { from: 'd/a.md', to: 'd/b.md' })).status).toBe(409);
  expect((await send('PATCH', '/api/files', { from: 'zz.md', to: 'y.md' })).status).toBe(404);
  expect((await send('PATCH', '/api/files', { from: 'd/a.md', to: '../x.md' })).status).toBe(400);
  const rm = await send('DELETE', '/api/files', { path: 'd/b.md' });
  expect(rm.status).toBe(200);
  expect(existsSync(join(dir, 'files/d/b.md'))).toBe(false);
  const bin = join(root, 'design', '.trash');
  expect(readdirSync(bin).some(n => n.startsWith('coffee-files-'))).toBe(true);
  expect((await send('DELETE', '/api/files', { path: 'd/b.md' })).status).toBe(404);
  expect((await send('DELETE', '/api/files', { path: '../design.md' })).status).toBe(400);
  expect(existsSync(join(dir, 'design.md'))).toBe(true);
  sub.close();
});

test('view gives Markdown for text and HTML, the size for the rest; raw is an attachment', async () => {
  start();
  await upload([['a.html', '<h1>Menu</h1><p>Flat white</p>'], ['b.xlsx', 'abc']]);
  const html = await (await fetch(url('/api/files/view?path=a.html'))).json();
  expect(html.kind).toBe('text');
  expect(html.md).toMatch(/Menu/);
  expect(html.md).not.toContain('<h1>');
  expect(await (await fetch(url('/api/files/view?path=b.xlsx'))).json()).toEqual({ kind: 'binary', size: 3 });
  expect((await fetch(url('/api/files/view?path=nope.md'))).status).toBe(404);
  expect((await fetch(url('/api/files/view?path=../design.md'))).status).toBe(400);
  expect((await fetch(url('/api/files/view'))).status).toBe(400);
  const raw = await fetch(url('/api/files/raw?path=b.xlsx'));
  expect(raw.status).toBe(200);
  expect(raw.headers.get('content-disposition')).toMatch(/^attachment; filename/);
  expect(await raw.text()).toBe('abc');
  expect((await fetch(url('/api/files/raw?path=../design.md'))).status).toBe(400);
});

test('while a round runs, files cannot change: 409 and nothing written', async () => {
  writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=sleep', process.execPath, fake], loginHint: '' }, lang: 'en' }));
  start();
  await upload([['a.md', 'one']]);
  await send('POST', '/api/comments', { target: 'erd:core#bookings', text: 'x' });
  expect((await send('POST', '/api/apply', {})).status).toBe(202);
  expect((await upload([['b.md', 'x']])).status).toBe(409);
  const mv = await send('PATCH', '/api/files', { from: 'a.md', to: 'c.md' });
  expect(mv.status).toBe(409);
  // A coded answer: the page says it in its own language.
  expect(mv.body.code).toBe('busy');
  const rm = await send('DELETE', '/api/files', { path: 'a.md' });
  expect(rm.status).toBe(409);
  expect(rm.body.code).toBe('busy');
  expect(readdirSync(join(dir, 'files'))).toEqual(['a.md']);
});

test('GET /api/refs/view gives the saved source of a reference as Markdown; 404 for a stranger or one never seen', async () => {
  const { addRef, setSeen } = await import('../src/refs.ts');
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'confluence-1-v2.html'), '<h1>Booking</h1>\n<p>Needs a name.</p>');
  addRef(dir, { url: PRD, kind: 'page', role: 'prd' });
  const NEW = 'https://acme.atlassian.net/wiki/spaces/X/pages/2/B';
  addRef(dir, { url: NEW, kind: 'page' });
  setSeen(dir, PRD, { version: 2, source: 'source/confluence-1-v2.html' });
  start();
  const r = await fetch(url(`/api/refs/view?url=${encodeURIComponent(PRD)}`));
  expect(r.status).toBe(200);
  const b = (await r.json()) as any;
  expect(b).toMatchObject({ version: 2, url: PRD });
  expect(b.md).toMatch(/Booking/);
  expect(b.md).not.toContain('<h1>');
  expect((await fetch(url(`/api/refs/view?url=${encodeURIComponent(NEW)}`))).status).toBe(404);
  expect((await fetch(url('/api/refs/view?url=https%3A%2F%2Fx.test%2F'))).status).toBe(404);
  expect((await fetch(url('/api/refs/view'))).status).toBe(400);
});

test('a link in the middle of a path is refused by move, remove, view and raw', async () => {
  start();
  const out = join(root, 'outside');
  mkdirSync(out);
  writeFileSync(join(out, 'x.md'), 'outside text');
  mkdirSync(join(dir, 'files'), { recursive: true });
  const { symlinkSync } = await import('node:fs');
  symlinkSync(out, join(dir, 'files/ln'));
  await upload([['a.md', 'one']]);
  expect((await send('PATCH', '/api/files', { from: 'ln/x.md', to: 'y.md' })).status).toBe(400);
  expect((await send('PATCH', '/api/files', { from: 'a.md', to: 'ln/a.md' })).status).toBe(400);
  expect((await send('DELETE', '/api/files', { path: 'ln/x.md' })).status).toBe(400);
  expect((await fetch(url('/api/files/view?path=ln/x.md'))).status).toBe(400);
  expect((await fetch(url('/api/files/raw?path=ln/x.md'))).status).toBe(400);
  expect(readdirSync(out)).toEqual(['x.md']);
});

test('a 19 MB file goes in; a 21 MB request is refused with 413 and a JSON error', async () => {
  start();
  const big = 'x'.repeat(19 * 1024 * 1024);
  const ok = await upload([['big.txt', big]]);
  expect(ok.status).toBe(201);
  expect(ok.body.added).toEqual(['big.txt']);
  const form = new FormData();
  form.append('file', new File(['x'.repeat(21 * 1024 * 1024)], 'huge.txt'));
  const r = await fetch(url('/api/files'), { method: 'POST', headers: { origin: originOf(server!.url) }, body: form });
  expect(r.status).toBe(413);
  expect(existsSync(join(dir, 'files/huge.txt'))).toBe(false);
});

test('raw names the download safely', async () => {
  start();
  await upload([['it\'s (a) *menu*.txt', 'x']]);
  const r = await fetch(url(`/api/files/raw?path=${encodeURIComponent("it's (a) *menu*.txt")}`));
  const cd = r.headers.get('content-disposition')!;
  expect(cd).toContain('filename="');
  expect(cd).toContain("filename*=UTF-8''it%27s%20%28a%29%20%2Amenu%2A.txt");
});

test('a file of exactly the limit goes in in one request, and a move onto a file-as-folder is 409', async () => {
  start();
  const { MAX_FILE_BYTES } = await import('../src/files.ts');
  const r = await upload([['limit.bin', 'x'.repeat(MAX_FILE_BYTES)]]);
  expect(r.status).toBe(201);
  expect(r.body.added).toEqual(['limit.bin']);
  await upload([['a.md', 'one'], ['b.md', 'two']]);
  const mv = await send('PATCH', '/api/files', { from: 'b.md', to: 'a.md/x.md' });
  expect(mv.status).toBe(409);
  expect(mv.body.error).toMatch(/a\.md is a file, not a folder/);
});

test('dot-files and dot-folders of a dropped folder are refused by name, with a code', async () => {
  start();
  const r = await upload([['notes/a.md', '# A'], ['notes/.DS_Store', 'x'], ['notes/.git/HEAD', 'ref: main']]);
  expect(r.status).toBe(201);
  expect(r.body.added).toEqual(['notes/a.md']);
  expect(r.body.refused.map((x: { path: string; code: string }) => [x.path, x.code])).toEqual([
    ['notes/.DS_Store', 'hidden'],
    ['notes/.git/HEAD', 'hidden'],
  ]);
  expect(existsSync(join(dir, 'files/notes/.git'))).toBe(false);
});

test('a replace through the page moves the old file to the trash', async () => {
  start();
  await upload([['a.md', 'one']]);
  expect((await upload([['a.md', 'two']], { replace: '1' })).status).toBe(201);
  expect(readFileSync(join(dir, 'files', 'a.md'), 'utf8')).toBe('two');
  const bins = readdirSync(join(root, 'design', '.trash'));
  expect(readFileSync(join(root, 'design', '.trash', bins[0]!, 'a.md'), 'utf8')).toBe('one');
});
