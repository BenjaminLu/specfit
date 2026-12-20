import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesignOpenError, startServer } from '../src/server.ts';
import { at as pathAt, originOf } from './urls.ts';

const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
const bin = join(import.meta.dir, '../bin/specfit.ts');

let root: string;
let dir: string;
let server: { url: string; stop(): Promise<void> } | undefined;
const md = () => readFileSync(join(dir, 'design.md'), 'utf8');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'specfit-server-'));
  dir = join(root, 'design', 'coffee');
  mkdirSync(dir, { recursive: true });
  cpSync(fixture, join(dir, 'design.md'));
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

const start = (port = 0) => (server = startServer({ home: join(root, 'design'), name: 'coffee', port }));
/** The open design's paths, and the origin of its page. */
const at = (path: string) => pathAt(server!.url, path);
const origin = () => originOf(server!.url);
const get = async (path: string) => {
  const r = await fetch(at(path));
  return { status: r.status, body: (await r.json()) as any };
};
const send = async (method: string, path: string, body?: unknown, from: string | null = origin()) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (from !== null) headers.origin = from;
  const r = await fetch(at(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as any) : null };
};

/** Subscribes to /api/events and collects the events as they arrive. */
async function subscribe(url = server!.url) {
  const ac = new AbortController();
  const res = await fetch(pathAt(url, '/api/events'), { signal: ac.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const events: { event: string; data: any; at: number }[] = [];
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
          if (event) events.push({ event, data: data ? JSON.parse(data) : null, at: performance.now() });
        }
      }
    } catch {
      // aborted
    }
  })();
  return {
    events,
    async waitFor(n: number, ms: number) {
      const t0 = performance.now();
      while (events.filter(e => e.event === 'doc').length < n && performance.now() - t0 < ms) await Bun.sleep(10);
      return events.filter(e => e.event === 'doc');
    },
    close: () => ac.abort(),
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function exitsWithin(child: ReturnType<typeof spawn>, ms: number): Promise<number | null | 'timeout'> {
  const exited = new Promise<number | null>(res => child.on('exit', code => res(code)));
  const timeout = Bun.sleep(ms).then(() => 'timeout' as const);
  const r = await Promise.race([exited, timeout]);
  if (r === 'timeout') child.kill('SIGKILL');
  return r;
}

describe('server', () => {
  test('a JSON body over 1 MB is refused 413 with a reason, on a design and on the home', async () => {
    start();
    const big = { target: 'erd:core#bookings', text: 'x'.repeat(1024 * 1024 + 10) };
    const r = await send('POST', '/api/comments', big);
    expect(r.status).toBe(413);
    expect(r.body.error).toMatch(/1 MB/);
    const h = await fetch(`${origin()}/api/designs`, { method: 'POST', headers: { origin: origin(), 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(1024 * 1024 + 10) }) });
    expect(h.status).toBe(413);
    expect(((await h.json()) as { error: string }).error).toMatch(/1 MB/);
  });

  test('GET /api/doc returns the parsed fixture with 1 issue', async () => {
    start();
    const { status, body } = await get('/api/doc');
    expect(status).toBe(200);
    expect(body.doc.title).toBe('咖啡手沖課程預約');
    expect(body.doc.nodes.some((n: any) => n.kind === 'sequence' && n.id === 'booking')).toBe(true);
    const real = body.issues.filter((i: any) => !i.placeholderFor);
    expect(real).toHaveLength(1);
    expect(real[0]).toMatchObject({ target: 'sequence:booking#m2', key: 'GET /classes/{id}/seats' });
    expect(body.version).toBe(1);
    expect(body.diff).toEqual({});
    expect(body.history.map((h: any) => h.v)).toEqual([1]);
    expect(body.config.lang).toBe('zh-TW');
    expect(body.related['openapi:api#postBookings']).toContain('erd:core#bookings');
  });

  test('a POST without same Origin is refused 403', async () => {
    start();
    const before = md();
    expect((await send('POST', '/api/comments', { target: 'prose:doc#p-goal', text: 'x' }, null)).status).toBe(403);
    expect((await send('POST', '/api/comments', { target: 'prose:doc#p-goal', text: 'x' }, 'http://evil.example')).status).toBe(403);
    const port = new URL(server!.url).port;
    expect((await send('POST', '/api/comments', { target: 'prose:doc#p-goal', text: 'x' }, `http://localhost:${port}`)).status).toBe(403);
    expect((await send('POST', '/api/undo', undefined, null)).status).toBe(403);
    expect((await send('DELETE', '/api/comments/c1', undefined, 'http://evil.example')).status).toBe(403);
    expect(md()).toBe(before);
  });

  test('a request whose Host is not the loopback address is refused 403 (DNS rebinding)', async () => {
    start();
    const r = await fetch(at('/api/doc'), { headers: { host: 'evil.example' } });
    expect(r.status).toBe(403);
  });

  test('editing design.md on disk emits an SSE doc event within 1000 ms', async () => {
    start();
    const sub = await subscribe();
    const t0 = performance.now();
    writeFileSync(join(dir, 'design.md'), md().replace('近期課程', '近期的課程'));
    const docs = await sub.waitFor(1, 1000);
    sub.close();
    expect(docs).toHaveLength(1);
    expect(docs[0]!.at - t0).toBeLessThan(1000);
    expect(docs[0]!.data.version).toBe(2);
    const { body } = await get('/api/doc');
    expect(body.history.map((h: any) => h.note)).toEqual(['initial', 'manual edit']);
    expect(body.diff).toEqual({ 'prose:doc#p-goal': 'mod' });
  });

  test('POST /api/comments then GET /api/doc shows the comment and the file has the marker', async () => {
    start();
    const r = await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '這步要先檢查名額' });
    expect(r.status).toBe(201);
    expect(r.body.comment).toMatchObject({ id: 'c1', target: ['sequence:booking#m4'], text: '這步要先檢查名額', status: 'open' });
    const { body } = await get('/api/doc');
    expect(body.doc.comments).toEqual([expect.objectContaining({ id: 'c1', text: '這步要先檢查名額' })]);
    expect(body.version).toBe(2);
    expect(md()).toContain('<!-- @sf-comment id=c1 target="sequence:booking#m4"');
  });

  test('POST /api/comments takes several targets and refuses a bad body', async () => {
    start();
    const r = await send('POST', '/api/comments', { target: ['erd:core#bookings', 'openapi:api#postBookings'], text: 'both' });
    expect(r.body.comment.target).toEqual(['erd:core#bookings', 'openapi:api#postBookings']);
    expect((await send('POST', '/api/comments', { target: 'x', text: '' })).status).toBe(400);
    expect((await send('POST', '/api/comments', { text: 'no target' })).status).toBe(400);
    const bad = await fetch(at('/api/comments'), { method: 'POST', headers: { origin: origin() }, body: '{nope' });
    expect(bad.status).toBe(400);
  });

  test('a target with whitespace in it is refused: targets are single tokens', async () => {
    start();
    for (const target of ['openapi:api#missing:GET /classes/{id}/seats', ['erd:core#bookings', 'a\tb'], 'x\ny']) {
      expect((await send('POST', '/api/comments', { target, text: 'x' })).status).toBe(400);
    }
    expect((await send('POST', '/api/comments', { target: 'openapi:api#missing:GET:/classes/{id}/seats', text: 'x' })).status).toBe(201);
  });

  test('GET /fonts/… serves the bundled fonts and nothing else', async () => {
    start();
    const woff = await fetch(at('/fonts/geist/Geist-Variable.woff2'));
    expect(woff.status).toBe(200);
    expect(woff.headers.get('content-type')).toBe('font/woff2');
    expect(new TextDecoder().decode((await woff.arrayBuffer()).slice(0, 4))).toBe('wOF2');
    expect((await fetch(at('/fonts/newsreader/Newsreader-Variable.ttf'))).headers.get('content-type')).toBe('font/ttf');
    expect((await fetch(at('/fonts/geist/OFL.txt'))).status).toBe(404);
    expect((await fetch(at('/fonts/geist/nope.woff2'))).status).toBe(404);
    expect((await fetch(at('/fonts/../server.ts'))).status).toBe(404);
  });

  test("the server's own write fires one doc event and is not recorded as a manual edit", async () => {
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'prose:doc#p-goal', text: 'one' });
    await sub.waitFor(1, 1000);
    await Bun.sleep(400); // well past the watcher's debounce
    sub.close();
    expect(sub.events.filter(e => e.event === 'doc').map(e => e.data.version)).toEqual([2]);
    const { body } = await get('/api/doc');
    expect(body.history.map((h: any) => h.note)).toEqual(['initial', 'comment c1']);
  });

  test('PATCH and DELETE /api/comments/:id edit and remove the comment; an unknown id is 404', async () => {
    start();
    await send('POST', '/api/comments', { target: 'prose:doc#p-goal', text: 'one' });
    expect((await send('PATCH', '/api/comments/c1', { text: 'two' })).status).toBe(200);
    expect((await get('/api/doc')).body.doc.comments[0].text).toBe('two');
    expect((await send('PATCH', '/api/comments/c9', { text: 'x' })).status).toBe(404);
    expect((await send('DELETE', '/api/comments/c9')).status).toBe(404);
    expect((await send('DELETE', '/api/comments/c1')).status).toBe(200);
    expect((await get('/api/doc')).body.doc.comments).toEqual([]);
    expect(md()).not.toContain('@sf-comment');
    expect((await get('/api/doc')).body.history).toHaveLength(4);
  });

  test('POST /api/undo and /api/redo move between versions; nothing to undo is 409', async () => {
    start();
    const orig = md();
    expect((await send('POST', '/api/undo')).status).toBe(409);
    await send('POST', '/api/comments', { target: 'prose:doc#p-goal', text: 'one' });
    const withComment = md();
    const u = await send('POST', '/api/undo');
    expect(u).toEqual({ status: 200, body: { version: 1 } });
    expect(md()).toBe(orig);
    expect((await get('/api/doc')).body.version).toBe(1);
    expect(await send('POST', '/api/redo')).toEqual({ status: 200, body: { version: 2 } });
    expect(md()).toBe(withComment);
    expect((await send('POST', '/api/redo')).status).toBe(409);
  });

  test('POST /api/prose/:id is a direct edit that becomes a new version', async () => {
    start();
    const r = await send('POST', '/api/prose/p-goal', { text: '讓人在 App 上預約手沖課程。' });
    expect(r).toEqual({ status: 200, body: { version: 2 } });
    expect(md()).toContain('<!-- @id p-goal -->\n讓人在 App 上預約手沖課程。\n');
    const { body } = await get('/api/doc');
    expect(body.doc.nodes.find((n: any) => n.id === 'p-goal').text).toBe('讓人在 App 上預約手沖課程。');
    expect(body.diff).toEqual({ 'prose:doc#p-goal': 'mod' });
    expect(body.history.at(-1).note).toBe('edit p-goal');

    expect((await send('POST', '/api/prose/h-goal', { text: '目的' })).status).toBe(200);
    expect(md()).toContain('<!-- @id h-goal -->\n## 目的\n');
  });

  test('POST /api/prose/:id refuses an unknown id and text that would change the structure', async () => {
    start();
    const before = md();
    expect((await send('POST', '/api/prose/p-nope', { text: 'x' })).status).toBe(404);
    expect((await send('POST', '/api/prose/p-goal', { text: 'one\n\ntwo' })).status).toBe(400);
    expect((await send('POST', '/api/prose/p-goal', { text: '```flow id=x' })).status).toBe(400);
    expect((await send('POST', '/api/prose/h-goal', { text: 'a\nb' })).status).toBe(400);
    expect((await send('POST', '/api/prose/p-goal', { text: '' })).status).toBe(400);
    expect(md()).toBe(before);
  });

  test('GET /api/version/1 is read-only', async () => {
    start();
    const orig = md();
    await send('POST', '/api/prose/p-goal', { text: 'changed' });
    const { status, body } = await get('/api/version/1');
    expect(status).toBe(200);
    expect(body.version).toBe(1);
    expect(body.doc.nodes.find((n: any) => n.id === 'p-goal').text).not.toBe('changed');
    expect(body.history.map((h: any) => h.v)).toEqual([1, 2]);
    expect(body.diff).toEqual({});
    expect(body.issues.filter((i: any) => !i.placeholderFor)).toHaveLength(1);
    const v2 = await get('/api/version/2');
    expect(v2.body.diff).toEqual({ 'prose:doc#p-goal': 'mod' });
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect([404, 405]).toContain((await send(m, '/api/version/1', {})).status);
    expect((await get('/api/version/2')).body.version).toBe(2);
    expect(readFileSync(join(dir, '.history/1.md'), 'utf8')).toBe(orig);
  });

  test('GET /api/version/:v of a version not in history is 404', async () => {
    start();
    expect((await get('/api/version/7')).status).toBe(404);
    expect((await get('/api/version/abc')).status).toBe(404);
    expect((await get('/api/version/0')).status).toBe(404);
  });

  test('POST /api/import takes a multipart document only, from the page (tests/import.test.ts has the rest)', async () => {
    start();
    expect((await send('POST', '/api/import', {})).status).toBe(400);
    expect((await send('POST', '/api/import', {}, null)).status).toBe(403);
  });

  test('S3 a cross-site GET is refused, but for a top-level visit to the home page or a design page', async () => {
    start();
    const home = new URL(server!.url).origin;
    const cross = (url: string, mode = 'cors', dest = 'empty') =>
      fetch(url, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': mode, 'sec-fetch-dest': dest }, redirect: 'manual' });
    expect((await cross(at('/api/doc'))).status).toBe(403);
    expect((await cross(at('/api/events'))).status).toBe(403);
    expect((await cross(`${home}/api/designs`)).status).toBe(403);
    expect((await cross(at('/api/doc'), 'navigate', 'document')).status).toBe(403);
    expect((await cross(`${home}/`, 'navigate', 'iframe')).status).toBe(403);
    expect((await cross(`${home}/`, 'navigate', 'document')).status).toBe(200);
    expect((await cross(`${home}/d/coffee/`, 'navigate', 'document')).status).toBe(200);
    expect((await cross(`${home}/d/coffee`, 'navigate', 'document')).status).toBe(302);
    // The page's own requests, and a visit typed in the address bar, go through.
    expect((await fetch(at('/api/doc'), { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
    expect((await fetch(at('/'), { headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' } })).status).toBe(200);
  });

  test('L2 a same-site GET (another port of this machine) is refused as a cross-site one is, but for a top-level visit', async () => {
    start();
    const home = new URL(server!.url).origin;
    const from = (url: string, mode = 'cors', dest = 'empty') =>
      fetch(url, { headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': mode, 'sec-fetch-dest': dest }, redirect: 'manual' });
    expect((await from(at('/api/doc'))).status).toBe(403);
    expect((await from(`${home}/api/designs`)).status).toBe(403);
    expect((await from(`${home}/`, 'navigate', 'document')).status).toBe(200);
    expect((await from(`${home}/d/coffee/`, 'navigate', 'document')).status).toBe(200);
  });

  test('L3 a JSON answer says nosniff, a refusal too', async () => {
    start();
    expect((await fetch(at('/api/doc'))).headers.get('x-content-type-options')).toBe('nosniff');
    expect((await fetch(`${new URL(server!.url).origin}/api/designs`)).headers.get('x-content-type-options')).toBe('nosniff');
    expect((await fetch(at('/api/nope'))).headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('GET / serves the page', async () => {
    start();
    const r = await fetch(at('/'));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    const html = await r.text();
    expect(html).toContain('Specfit');
    // the bundled page: ui/main.ts inlined, with the styles
    expect(html).toMatch(/<div id="app"><\/div><script type="module" nonce="([^"]+)">/);
    // The one inline script runs by its nonce, which changes with every page.
    const nonce = /nonce="([^"]+)"/.exec(html)![1]!;
    expect(r.headers.get('content-security-policy')).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect((await (await fetch(at('/'))).text()).includes(nonce)).toBe(false);
    expect(html).toContain('--bg:#fbfaf7');
    expect(html).not.toMatch(/<\/script>[\s\S]*<\/script>/);
  });

  test('PUT /api/layout saves .layout.json beside design.md, never in it; GET /api/doc returns it', async () => {
    start();
    const before = md();
    const layout = { core: { classes: { x: 40, y: 40 }, bookings: { x: 500.4, y: 60 } } };
    const r = await send('PUT', '/api/layout', layout);
    expect(r.status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, '.layout.json'), 'utf8'))).toEqual({ core: { classes: { x: 40, y: 40 }, bookings: { x: 500, y: 60 } } });
    expect(md()).toBe(before);
    expect((await get('/api/doc')).body.layout.core.bookings).toEqual({ x: 500, y: 60 });
    expect((await send('PUT', '/api/layout', { core: { classes: { x: 'a', y: 1 } } })).status).toBe(400);
    expect((await send('PUT', '/api/layout', layout, null)).status).toBe(403);
  });

  test('binds 127.0.0.1 only', async () => {
    start();
    const u = new URL(server!.url);
    expect(u.hostname).toBe('127.0.0.1');
    const others = Object.values(networkInterfaces())
      .flat()
      .filter(a => a && !a.internal && a.family === 'IPv4')
      .map(a => a!.address);
    for (const host of [...others.slice(0, 2), '[::1]']) {
      const err = await fetch(`http://${host}:${u.port}/api/doc`, { signal: AbortSignal.timeout(2000) }).then(
        () => null,
        e => e,
      );
      expect(err).not.toBeNull();
    }
  });

  test('the default port is 4870; a taken port moves to the next one up', async () => {
    const blocker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('busy') });
    try {
      start(blocker.port);
      expect(new URL(server!.url).port).toBe(String(blocker.port! + 1));
    } finally {
      blocker.stop(true);
    }
  });

  test('stop() lets the process end by itself', async () => {
    const child = spawn(process.execPath, [join(import.meta.dir, 'server-child.ts'), join(root, 'design'), 'coffee'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout!.on('data', d => (out += d));
    expect(await exitsWithin(child, 8000)).toBe(0);
    expect(out).toContain('stopped');
  });

  test('importing the DBML parser does not keep the process alive', async () => {
    const child = spawn(process.execPath, ['-e', `await import(${JSON.stringify(join(import.meta.dir, '../src/parse/dbml.ts'))})`], { stdio: 'ignore' });
    expect(await exitsWithin(child, 5000)).toBe(0);
  });
});

describe('apply over the server', () => {
  const fake = join(import.meta.dir, 'fake-agent.ts');
  /** Points the shared specfit.json at the fake agent in `mode`; extra env goes on the command line through env(1). */
  const useFake = (mode: string, env: Record<string, string> = {}) =>
    writeFileSync(
      join(root, 'design', 'specfit.json'),
      JSON.stringify({ agent: { command: ['env', `FAKE_AGENT=${mode}`, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), process.execPath, fake], loginHint: 'claude, then /login' }, lang: 'en' }),
    );
  const until = async (sub: Awaited<ReturnType<typeof subscribe>>, event: string, ms = 10_000) => {
    const t0 = performance.now();
    while (!sub.events.some(e => e.event === event) && performance.now() - t0 < ms) await Bun.sleep(20);
    const e = sub.events.find(x => x.event === event);
    if (!e) throw new Error(`no ${event} within ${ms} ms; got ${sub.events.map(x => x.event).join(', ')}`);
    return e;
  };

  test('POST /api/apply runs one round: 202 with its ids, lines, then apply:done and one new version', async () => {
    useFake('two');
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '送出前要先確認還有名額，滿了回 409' });
    await send('POST', '/api/comments', { target: 'erd:core#bookings', text: '要記錄預約狀態' });
    const r = await send('POST', '/api/apply', {});
    expect(r.status).toBe(202);
    expect(r.body.ids).toEqual(['c2', 'c1']); // target order: erd:core#bookings, then sequence:booking#m4
    expect((await until(sub, 'apply:start')).data.ids).toEqual(['c2', 'c1']);
    const done = await until(sub, 'apply:done');
    sub.close();
    expect(sub.events.filter(e => e.event === 'apply:line').map(e => e.data.line)).toContain('Edit design.working.md: bookings.status');
    expect(done.data.ok).toBe(true);
    expect(done.data.resolved.sort()).toEqual(['c1', 'c2']);
    expect(done.data.diff['sequence:booking#m4']).toBe('mod');
    expect(done.data.diff['erd:core#bookings.status']).toBe('new');
    const { body } = await get('/api/doc');
    expect(body.apply).toBe(null);
    expect(body.history.map((h: any) => h.note)).toEqual(['initial', 'comment c1', 'comment c2', 'apply c2,c1']);
    // the changes tab groups by comment
    expect(body.changes).toEqual([
      { src: 'c2', items: [{ target: 'erd:core#bookings.status', kind: 'new', collateral: false }] },
      { src: 'c1', items: [{ target: 'sequence:booking#m4', kind: 'mod', collateral: false }] },
    ]);
  });

  test('ruling 2: the working-copy writes of a slow round make no version; only the commit does', async () => {
    useFake('two', { FAKE_STEP: '500' });
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '送出前要先確認還有名額' });
    await send('POST', '/api/apply', {});
    await until(sub, 'apply:done');
    await Bun.sleep(400); // past the watcher's debounce and settle
    sub.close();
    const { body } = await get('/api/doc');
    expect(body.history.map((h: any) => h.note)).toEqual(['initial', 'comment c1', 'apply c1']);
    expect(sub.events.filter(e => e.event === 'doc').map(e => e.data.version)).toEqual([2, 3]);
  });

  test('ruling 1: the working copy streams as apply:preview while the agent works, diffed against the start', async () => {
    useFake('two', { FAKE_STEP: '900' });
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '送出前要先確認還有名額' });
    await send('POST', '/api/comments', { target: 'erd:core#bookings', text: '要記錄預約狀態' });
    const t0 = performance.now();
    await send('POST', '/api/apply', {});
    const first = await until(sub, 'apply:preview');
    expect(first.at - t0).toBeLessThan(2900);
    expect(sub.events.some(e => e.event === 'apply:done')).toBe(false);
    expect(first.data.diff).toEqual({ 'sequence:booking#m4': 'mod' });
    expect(first.data.doc.comments.find((c: any) => c.id === 'c1').status).toBe('applying');
    // design.md itself is untouched while the preview shows the change
    expect(md()).not.toContain('(seats checked)');
    await until(sub, 'apply:done');
    sub.close();
    const previews = sub.events.filter(e => e.event === 'apply:preview');
    expect(previews.length).toBeGreaterThanOrEqual(2);
    expect(previews.at(-1)!.data.diff['erd:core#bookings.status']).toBe('new');
  });

  test('ruling 1: a half-written working copy is never sent as a preview', async () => {
    useFake('half', { FAKE_STEP: '900' });
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
    await send('POST', '/api/apply', {});
    await until(sub, 'apply:done');
    sub.close();
    const previews = sub.events.filter(e => e.event === 'apply:preview');
    expect(previews.length).toBe(1);
    const blocks = (d: any) => d.doc.nodes.filter((n: any) => n.kind && n.raw !== undefined && 'error' in n && n.error);
    expect(blocks(previews[0]!.data)).toEqual([]);
    expect(previews[0]!.data.diff).toEqual({ 'sequence:booking#m4': 'mod' });
  });

  test('ruling 5: a second POST /api/apply while one runs is 409 busy; comments still go in, edits to the round wait', async () => {
    useFake('comment-meanwhile', { FAKE_WAIT: '800' });
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下這步' });
    expect((await send('POST', '/api/apply', {})).status).toBe(202);
    const again = await send('POST', '/api/apply', {});
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/^busy/);
    expect((await get('/api/doc')).body.apply.ids).toEqual(['c1']);
    expect((await send('POST', '/api/comments', { target: 'erd:core#bookings', text: '下一輪' })).status).toBe(201);
    expect((await send('PATCH', '/api/comments/c1', { text: 'x' })).status).toBe(409);
    expect((await send('DELETE', '/api/comments/c1')).status).toBe(409);
    expect((await send('POST', '/api/undo')).status).toBe(409);
    expect((await send('POST', '/api/prose/p-goal', { text: 'x' })).status).toBe(409);
    const done = await until(sub, 'apply:done');
    sub.close();
    expect(done.data.resolved).toEqual(['c1']);
    const { body } = await get('/api/doc');
    expect(body.doc.comments.map((c: any) => [c.id, c.status])).toEqual(expect.arrayContaining([['c1', 'applied'], ['c2', 'open']]));
  });

  test('a comment open at the start but outside the round (the 21st) cannot be edited or deleted mid-round either', async () => {
    useFake('comment-meanwhile', { FAKE_WAIT: '800' });
    start();
    const sub = await subscribe();
    for (let i = 1; i <= 21; i++) await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: `第 ${i} 則` });
    const r = await send('POST', '/api/apply', {});
    expect(r.body.ids.length).toBe(20);
    expect(r.body.ids).not.toContain('c21');
    const patch = await send('PATCH', '/api/comments/c21', { text: 'x' });
    expect(patch.status).toBe(409);
    expect(patch.body.error).toContain('when the round ends');
    expect((await send('DELETE', '/api/comments/c21')).status).toBe(409);
    const done = await until(sub, 'apply:done');
    sub.close();
    expect(done.data.ok).toBe(true);
    expect((await send('PATCH', '/api/comments/c21', { text: 'x' })).status).toBe(200);
  });

  test("a hand edit of design.md during a round: apply:error stale, the edit kept as the captain's version", async () => {
    useFake('comment-meanwhile', { FAKE_WAIT: '900' });
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下這步' });
    await send('POST', '/api/apply', {});
    await Bun.sleep(150);
    writeFileSync(join(dir, 'design.md'), md().replace('付款、候補名單與取消預約不在這一版。', '我手改的'));
    const err = await until(sub, 'apply:error');
    sub.close();
    expect(err.data.reason).toBe('stale');
    expect(md()).toContain('我手改的');
    expect(md()).not.toContain('(seats checked)');
    const { body } = await get('/api/doc');
    expect(body.history.map((h: any) => h.note)).toEqual(['initial', 'comment c1', 'manual edit']);
    expect(body.doc.comments[0].status).toBe('open');
  });

  test('not logged in: apply:error notLoggedIn with the login hint; a 403 or agent text about logins is not', async () => {
    useFake('not-logged-in');
    start();
    let sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
    await send('POST', '/api/apply', {});
    const e1 = await until(sub, 'apply:error');
    sub.close();
    expect(e1.data.reason).toBe('notLoggedIn');
    expect(e1.data.loginHint).toBe('claude, then /login');
    useFake('says-unauthorized');
    sub = await subscribe();
    await send('POST', '/api/apply', {});
    const e2 = await until(sub, 'apply:error');
    sub.close();
    expect(e2.data.reason).toBe('agent');
    expect(e2.data.detail).toContain('403');
  });

  test('a broken specfit.json refuses the round (400) instead of falling back to the default agent', async () => {
    writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: 'claude -p' } }));
    start();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
    const r = await send('POST', '/api/apply', {});
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('agent.command');
  });

  test('a working copy swapped for a named pipe ends the round as contract and never blocks the server', async () => {
    useFake('fifo');
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
    const t0 = performance.now();
    await send('POST', '/api/apply', {});
    const err = await until(sub, 'apply:error', 8000);
    sub.close();
    expect(err.data.reason).toBe('contract');
    expect(err.data.detail).toContain('not a regular file');
    expect(performance.now() - t0).toBeLessThan(8000);
    expect((await get('/api/doc')).status).toBe(200);
  });

  test('nothing open to apply is 409', async () => {
    useFake('happy');
    start();
    expect((await send('POST', '/api/apply', {})).status).toBe(409);
  });

  test('an error inside the round is apply:error internal; the server keeps serving', async () => {
    useFake('comment-meanwhile', { FAKE_WAIT: '700' });
    start();
    const sub = await subscribe();
    await send('POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下這步' });
    await send('POST', '/api/apply', {});
    await Bun.sleep(150);
    rmSync(join(dir, 'design.md'));
    const err = await until(sub, 'apply:error');
    sub.close();
    expect(err.data.reason).toBe('internal');
    writeFileSync(join(dir, 'design.md'), readFileSync(fixture, 'utf8'));
    expect((await get('/api/doc')).status).toBe(200);
    expect((await get('/api/doc')).body.apply).toBe(null);
  });
});

describe('many designs on one server', () => {
  const fake = join(import.meta.dir, 'fake-agent.ts');
  const home = () => join(root, 'home');
  const put = (name: string, md: string) => {
    mkdirSync(join(home(), name), { recursive: true });
    writeFileSync(join(home(), name, 'design.md'), md);
  };
  const file = (name: string) => readFileSync(join(home(), name, 'design.md'), 'utf8');
  /** Design `name`'s own agent: the fake one in `mode`. */
  const agent = (name: string, mode: string, env: Record<string, string> = {}) =>
    writeFileSync(
      join(home(), name, 'specfit.json'),
      JSON.stringify({ agent: { command: ['env', `FAKE_AGENT=${mode}`, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), process.execPath, fake], loginHint: 'fake login' } }),
    );
  const open = () => (server = startServer({ home: home(), port: 0 }));
  /** The server's address for one design. */
  const on = (name: string) => `${origin()}/d/${encodeURIComponent(name)}/`;
  const call = async (name: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(pathAt(on(name), path), { method, headers: { origin: origin(), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ended = async (sub: Awaited<ReturnType<typeof subscribe>>) => {
    const t0 = performance.now();
    const found = () => sub.events.find(e => e.event === 'apply:done' || e.event === 'apply:error');
    while (!found() && performance.now() - t0 < 10_000) await Bun.sleep(20);
    if (!found()) throw new Error(`the round did not end; got ${sub.events.map(e => e.event).join(', ')}`);
    return found()!;
  };
  const text = readFileSync(fixture, 'utf8');

  beforeEach(() => {
    put('a', text.replace('咖啡手沖課程預約', 'Design A'));
    put('b', text.replace('咖啡手沖課程預約', 'Design B'));
  });

  test('two designs on one server', async () => {
    open();
    expect((await call('a', 'GET', '/api/doc')).body).toMatchObject({ name: 'a', path: join(home(), 'a', 'design.md'), doc: { title: 'Design A' } });
    expect((await call('b', 'GET', '/api/doc')).body).toMatchObject({ name: 'b', path: join(home(), 'b', 'design.md'), doc: { title: 'Design B' } });
    const before = file('b');
    expect((await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'only in a' })).status).toBe(201);
    expect(file('a')).toContain('only in a');
    expect(file('b')).toBe(before);
    expect((await call('b', 'GET', '/api/doc')).body.version).toBe(1);
  });

  test('events stay with their design', async () => {
    agent('a', 'comment-meanwhile', { FAKE_WAIT: '800' });
    open();
    const [a, b] = [await subscribe(on('a')), await subscribe(on('b'))];
    await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下這步' });
    expect((await call('a', 'POST', '/api/apply', {})).status).toBe(202);
    await Bun.sleep(300); // the round is well under way
    expect(b.events).toEqual([]);
    expect((await call('b', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'meanwhile' })).status).toBe(201);
    expect((await call('b', 'POST', '/api/undo')).status).toBe(200); // a's round freezes nothing here
    expect((await ended(a)).event).toBe('apply:done');
    await Bun.sleep(200);
    a.close();
    b.close();
    expect(new Set(b.events.map(e => e.event))).toEqual(new Set(['doc']));
    expect(file('b')).not.toContain('(seats checked)');
  });

  test('in a git repo, work on one design does not fail the round running in another; an agent writing there does', async () => {
    spawnSync('git', ['init', '-q', root]);
    agent('a', 'comment-meanwhile', { FAKE_WAIT: '1200' });
    agent('b', 'happy');
    put('c', '# c\n');
    agent('c', 'import-nothing');
    open();
    const [a, b] = [await subscribe(on('a')), await subscribe(on('b'))];
    for (const n of ['a', 'b']) await call(n, 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下這步' });
    expect((await call('a', 'POST', '/api/apply', {})).status).toBe(202);
    expect((await call('b', 'POST', '/api/apply', {})).status).toBe(202);
    const form = new FormData();
    form.set('text', '# c\n\nA document.\n');
    form.set('format', 'markdown');
    expect((await fetch(`${on('c')}api/import`, { method: 'POST', headers: { origin: origin() }, body: form })).status).toBe(202);
    expect((await ended(b)).data).toMatchObject({ ok: true });
    expect((await call('b', 'POST', '/api/export/write', {})).status).toBe(200);
    expect((await ended(a)).data).toMatchObject({ ok: true });
    a.close();
    b.close();

    writeFileSync(join(home(), 'a', 'specfit.json'), JSON.stringify({ agent: { command: ['sh', '-c', 'echo planted >> ../../b/design.md'], loginHint: '' } }));
    const again = await subscribe(on('a'));
    await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '再改一下' });
    await call('a', 'POST', '/api/apply', {});
    const err = await ended(again);
    again.close();
    expect(err.data.reason).toBe('contract');
    expect(err.data.detail).toContain('home/b/design.md');
  });

  test("in a git repo, an agent's write into another design is reported even after Specfit wrote that file too", async () => {
    spawnSync('git', ['init', '-q', root]);
    agent('b', 'happy');
    open();
    await call('b', 'GET', '/api/doc');
    for (const [plant, over] of [
      ['printf planted >> ../../b/design.md', () => call('b', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'from the page' })],
      [`printf '{"lang":"en"}' > ../../b/specfit.json`, () => call('b', 'PUT', '/api/config', { cli: 'codex' })],
    ] as const) {
      const go = join(home(), 'a', '.apply', 'go');
      writeFileSync(join(home(), 'a', 'specfit.json'), JSON.stringify({ agent: { command: ['sh', '-c', `${plant}; touch go; sleep 1`], loginHint: '' } }));
      const sub = await subscribe(on('a'));
      await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
      expect((await call('a', 'POST', '/api/apply', {})).status).toBe(202);
      while (!existsSync(go)) await Bun.sleep(10);
      expect((await over()).status).toBeLessThan(300);
      const err = await ended(sub);
      sub.close();
      expect(err.data.reason).toBe('contract');
      expect(err.data.detail).toContain(plant.includes('design.md') ? 'home/b/design.md' : 'home/b/specfit.json');
    }
  });

  test('in a git repo, a hand edit from before the round, picked up during it, is not blamed on the agent', async () => {
    spawnSync('git', ['init', '-q', root]);
    agent('a', 'comment-meanwhile', { FAKE_WAIT: '600' });
    open();
    const sub = await subscribe(on('a'));
    await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
    await Bun.sleep(20);
    expect((await call('a', 'POST', '/api/apply', {})).status).toBe(202);
    // b was written by hand earlier (beforeEach) and is opened only now, under another letter case where the disk allows it.
    const b = existsSync(join(home(), 'B')) ? 'B' : 'b';
    expect((await call(b, 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'x' })).status).toBe(201);
    expect((await ended(sub)).data).toMatchObject({ ok: true });
    sub.close();
  });

  const remake = (name: string, md: string) => {
    rmSync(join(home(), name), { recursive: true });
    put(name, md);
  };
  const seesEdit = async (name: string) => {
    const sub = await subscribe(on(name));
    writeFileSync(join(home(), name, 'design.md'), file(name) + '\nBy hand.\n');
    expect(await sub.waitFor(1, 2000)).toHaveLength(1);
    sub.close();
    expect((await call(name, 'GET', '/api/doc')).body.history.at(-1).note).toBe('manual edit');
  };

  test('a design deleted and made again while the server runs is opened afresh', async () => {
    open();
    const old = await subscribe(on('a'));
    await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'old' });
    remake('a', '# New\n');
    const d = await call('a', 'GET', '/api/doc');
    expect(d).toMatchObject({ status: 200, body: { doc: { title: 'New', comments: [] } } });
    old.close();
    await seesEdit('a');

    // Gone is 404, and asking for it makes no folder.
    rmSync(join(home(), 'a'), { recursive: true });
    expect((await call('a', 'GET', '/api/doc')).status).toBe(404);
    expect(existsSync(join(home(), 'a'))).toBe(false);
    put('a', '# Third\n');
    expect((await call('a', 'GET', '/api/doc')).body.doc.title).toBe('Third');
    await seesEdit('a');

    // Emptied in place: the folder is the same one, its history is not there.
    for (const f of ['history.json', '.history']) rmSync(join(home(), 'a', f), { recursive: true });
    writeFileSync(join(home(), 'a', 'design.md'), '# Fourth\n');
    expect((await call('a', 'GET', '/api/doc')).body.doc.title).toBe('Fourth');
    await seesEdit('a');
  });

  for (const kind of ['apply', 'chat'] as const) {
    for (const asked of [true, false]) {
      test(`a round (${kind}) in a folder that was deleted and made again writes nothing into the new one${asked ? '' : ', even when nobody asks for the design meanwhile'}`, async () => {
        agent('a', 'comment-meanwhile', { FAKE_WAIT: '700' });
        open();
        await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
        const sub = await subscribe(on('a'));
        const body = kind === 'apply' ? {} : { text: '改一下', view: 'sequence' };
        expect((await call('a', 'POST', `/api/${kind}`, body)).status).toBe(202);
        await Bun.sleep(150);
        remake('a', '# New\n');
        if (asked) {
          const t0 = performance.now();
          expect((await call('a', 'GET', '/api/doc')).body).toMatchObject({ doc: { title: 'New' }, apply: null, chat: null, version: 1 });
          expect(performance.now() - t0).toBeLessThan(550); // the round was stopped, not waited out
        }
        await Bun.sleep(1000);
        sub.close();
        expect(file('a')).toBe('# New\n');
        expect(readdirSync(join(home(), 'a')).sort()).toEqual(asked ? ['.history', '.server.lock', 'design.md', 'history.json'] : ['design.md']);
        const d = await call('a', 'GET', '/api/doc');
        expect(d.body.history).toHaveLength(1);
        expect((await call('a', 'GET', '/api/chat')).body.lines).toEqual([]);
        // The design is free for a round of its own.
        agent('a', 'comment-meanwhile', { FAKE_WAIT: '10' });
        const again = await subscribe(on('a'));
        expect((await call('a', 'POST', '/api/chat', { text: 'x', view: 'prose' })).status).toBe(202);
        const t1 = performance.now();
        while (!again.events.some(e => e.event === 'chat:done') && performance.now() - t1 < 5000) await Bun.sleep(20);
        again.close();
        expect(again.events.some(e => e.event === 'chat:done')).toBe(true);
      });
    }
  }

  test('the import hint names the folder this server works on: --here only when it was started so', async () => {
    const form = () => {
      const f = new FormData();
      f.set('text', '# x\n');
      f.set('format', 'markdown');
      return f;
    };
    for (const here of [true, false]) {
      server = startServer({ home: home(), port: 0, here });
      const r = await fetch(`${on('a')}api/import`, { method: 'POST', headers: { origin: origin() }, body: form() });
      expect(r.status).toBe(409);
      expect(((await r.json()) as { error: string }).error.endsWith(`specfit import <file> --name <new name>${here ? ' --here' : ''}`)).toBe(true);
      expect((await call('a', 'GET', '/api/doc')).body.here).toBe(here);
      await server.stop();
      server = undefined;
    }
  });

  test('unknown or invalid design is 404', async () => {
    open();
    const before = readdirSync(home());
    for (const p of ['/d/nope/api/doc', '/d/..%2Fx/api/doc', '/d/%2e%2e%2fx/', '/d/.git/', '/d/%zz/', '/d/nope', '/d/..%2Fx', '/d//api/doc', '/api/doc']) {
      expect([p, (await fetch(origin() + p, { redirect: 'manual' })).status]).toEqual([p, 404]);
    }
    // A folder with no design.md is not a design, and opening it makes none.
    mkdirSync(join(home(), 'notes'));
    expect((await fetch(`${on('notes')}api/doc`)).status).toBe(404);
    expect(readdirSync(join(home(), 'notes'))).toEqual([]);
    expect(readdirSync(home()).sort()).toEqual([...before, 'notes'].sort());
    expect(existsSync(join(root, 'x'))).toBe(false);
  });

  test('the host check covers every route', async () => {
    open();
    for (const p of ['/', '/d/a', '/d/a/', '/d/a/api/doc', '/d/nope/']) {
      expect((await fetch(origin() + p, { headers: { host: 'evil.example' }, redirect: 'manual' })).status).toBe(403);
      expect((await fetch(origin() + p, { method: 'POST', redirect: 'manual' })).status).toBe(403);
    }
    const r = await fetch(origin() + '/');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
  });

  test('/d/<name> goes to /d/<name>/; a name outside ASCII is encoded in the address', async () => {
    put('咖啡預約', '# 咖啡\n');
    open();
    const r = await fetch(`${origin()}/d/${encodeURIComponent('咖啡預約')}?lang=en`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`/d/${encodeURIComponent('咖啡預約')}/?lang=en`);
    expect((await call('咖啡預約', 'GET', '/api/doc')).body.name).toBe('咖啡預約');
    await server!.stop();
    server = startServer({ home: home(), name: '咖啡預約', port: 0 });
    expect(server.url).toBe(on('咖啡預約'));
    expect((await get('/api/doc')).body.doc.title).toBe('咖啡');
  });

  test('one folder is one design, whatever the case of the name in the address', async () => {
    open();
    if (!existsSync(join(home(), 'A'))) return; // a case-sensitive disk: A is another, missing, design
    const sub = await subscribe(on('A'));
    await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'x' });
    expect(await sub.waitFor(1, 1000)).toHaveLength(1);
    sub.close();
    expect((await call('A', 'GET', '/api/doc')).body.name).toBe('a'); // the folder's own name
  });

  const lockOf = (name: string) => join(home(), name, '.server.lock');
  /** Another live process holding design `name`, with its address; `end` stops that process. */
  const heldElsewhere = (name: string, url = 'http://127.0.0.1:59999/d/a/') => {
    const other = spawn('sleep', ['60'], { stdio: 'ignore' });
    const lock = JSON.stringify({ pid: other.pid, at: new Date().toISOString(), n: 1, url });
    writeFileSync(lockOf(name), lock);
    const gone = new Promise(res => other.on('exit', res));
    return { pid: other.pid!, lock, end: () => (other.kill('SIGKILL'), gone) };
  };

  test('one Specfit per design: the lock is taken when a design is opened, names its address, and goes when the server stops', async () => {
    open();
    expect([existsSync(lockOf('a')), existsSync(lockOf('b'))]).toEqual([false, false]);
    await call('a', 'GET', '/api/doc');
    expect(JSON.parse(readFileSync(lockOf('a'), 'utf8'))).toMatchObject({ pid: process.pid, url: on('a') });
    expect(existsSync(lockOf('b'))).toBe(false);
    await call('b', 'GET', '/api/doc');
    expect(JSON.parse(readFileSync(lockOf('b'), 'utf8')).url).toBe(on('b'));
    await server!.stop();
    server = undefined;
    for (const n of ['a', 'b']) expect(readdirSync(join(home(), n)).filter(f => f.includes('.lock'))).toEqual([]);
  });

  test('a design another live Specfit has open: its page says so, its API is 409, nothing in it changes, the others work; it opens once that one is gone', async () => {
    const other = heldElsewhere('a');
    try {
      open();
      const before = readdirSync(join(home(), 'a')).sort();
      const r = await fetch(on('a'));
      expect(r.status).toBe(409);
      expect(r.headers.get('content-type')).toContain('text/html');
      const html = await r.text();
      expect(html).toContain(`a is open in another Specfit at http://127.0.0.1:59999/d/a/ (pid ${other.pid})`);
      const api = await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'x' });
      expect(api.status).toBe(409);
      expect(api.body.error).toContain('a is open in another Specfit');
      expect(readdirSync(join(home(), 'a')).sort()).toEqual(before);
      expect(readFileSync(lockOf('a'), 'utf8')).toBe(other.lock);
      expect((await call('b', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: 'x' })).status).toBe(201);
      expect(() => startServer({ home: home(), name: 'a', port: 0 })).toThrow(DesignOpenError);
    } finally {
      await other.end();
    }
    expect((await call('a', 'GET', '/api/doc')).status).toBe(200);
    expect(JSON.parse(readFileSync(lockOf('a'), 'utf8')).pid).toBe(process.pid);
  });

  test('an address in a lock that is not a Specfit server’s is neither linked nor opened', async () => {
    const other = heldElsewhere('a', 'javascript:alert(1)');
    try {
      open();
      const html = await (await fetch(on('a'))).text();
      expect(html).toContain(`(pid ${other.pid})`);
      expect(html).not.toContain('javascript:alert');
    } finally {
      await other.end();
    }
  });

  test('a design renamed or copied while it is open opens under its new name: the lock that came along is nobody’s', async () => {
    open();
    await call('a', 'GET', '/api/doc');
    cpSync(join(home(), 'a'), join(home(), 'copy'), { recursive: true });
    renameSync(join(home(), 'a'), join(home(), 'moved'));
    for (const n of ['copy', 'moved']) {
      expect([n, (await call(n, 'GET', '/api/doc')).status]).toEqual([n, 200]);
      expect(JSON.parse(readFileSync(lockOf(n), 'utf8')).url).toBe(on(n));
    }
    expect((await call('a', 'GET', '/api/doc')).status).toBe(404);
    expect(existsSync(join(home(), 'a'))).toBe(false);
  });

  test('stopping the server stops the round: the page hears it, the agent is gone, design.md is as it was, no lock or .apply/ left', async () => {
    const pids = join(root, 'pids');
    agent('a', 'stubborn', { FAKE_PIDS: pids });
    open();
    await call('a', 'POST', '/api/comments', { target: 'sequence:booking#m4', text: '改一下' });
    const before = file('a');
    const sub = await subscribe(on('a'));
    expect((await call('a', 'POST', '/api/apply', {})).status).toBe(202);
    const t0 = performance.now();
    while (!existsSync(pids) && performance.now() - t0 < 5000) await Bun.sleep(20);
    await Bun.sleep(50);
    const t1 = performance.now();
    await server!.stop();
    server = undefined;
    expect(performance.now() - t1).toBeLessThan(3500);
    expect((await ended(sub)).data.detail).toContain('Specfit is stopping; the agent was stopped and design.md is unchanged');
    sub.close();
    const left = readFileSync(pids, 'utf8').split(' ').map(Number);
    const alive = (pid: number) => spawnSync('kill', ['-0', String(pid)]).status === 0;
    for (let i = 0; i < 40 && left.some(alive); i++) await Bun.sleep(25);
    expect(left.map(alive)).toEqual([false, false]);
    expect(file('a')).toBe(before);
    expect(readdirSync(join(home(), 'a')).filter(f => f.includes('.lock') || f === '.apply')).toEqual([]);
  });

  test('startServer refuses a design that is not there, and makes no folder', () => {
    expect(() => startServer({ home: home(), name: 'nope', port: 0 })).toThrow('nope');
    expect(() => startServer({ home: home(), name: '../x', port: 0 })).toThrow('not a design name');
    expect(existsSync(join(home(), 'nope'))).toBe(false);
  });
});

describe('groupChanges', () => {
  test('a change goes to the comment it is on, in, or beside; a linked one is collateral, to the comment that names it', async () => {
    const { groupChanges } = await import('../src/export/changes.ts');
    const { parseDoc } = await import('../src/parse/doc.ts');
    const base = readFileSync(fixture, 'utf8');
    const c = (id: string, target: string, text: string) => `<!-- @sf-comment id=${id} target="${target}" at=2026-12-16T10:00 status=applied -->${text}<!-- /@sf-comment -->\n`;
    const doc = parseDoc(base + '\n' + c('c1', 'sequence:booking#m4', '滿了回 409') + c('c2', 'erd:core#bookings', '要記錄預約狀態'));
    const diff = new Map<string, 'new' | 'mod' | 'del'>([
      ['sequence:booking#m4', 'mod'],
      ['sequence:booking#m9', 'new'],
      ['erd:core#bookings.status', 'new'],
      ['openapi:api#postBookings@409', 'new'],
      ['openapi:api#postBookings@201', 'mod'],
      ['prose:doc#p-flow', 'mod'],
    ]);
    expect(groupChanges(doc, doc, diff, 'apply c2,c1')).toEqual([
      { src: 'c2', items: [{ target: 'erd:core#bookings.status', kind: 'new', collateral: false }, { target: 'openapi:api#postBookings@201', kind: 'mod', collateral: true }] },
      { src: 'c1', items: [{ target: 'sequence:booking#m4', kind: 'mod', collateral: false }, { target: 'sequence:booking#m9', kind: 'new', collateral: false }, { target: 'openapi:api#postBookings@409', kind: 'new', collateral: true }] },
      { src: null, items: [{ target: 'prose:doc#p-flow', kind: 'mod', collateral: true }] },
    ]);
    expect(groupChanges(doc, doc, diff, 'comment c3')).toBe(null);
  });
});

describe('specfit command', () => {
  const cli = (args: string[], cwd = root) =>
    spawn(process.execPath, [bin, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: root, SPECFIT_HOME: join(root, 'design') } });
  const collect = (child: ReturnType<typeof spawn>) => {
    const o = { out: '' };
    child.stdout!.on('data', d => (o.out += d));
    child.stderr!.on('data', d => (o.out += d));
    return o;
  };
  const untilUrl = async (o: { out: string }, ms = 8000) => {
    const t0 = performance.now();
    while (!/http:\/\/127\.0\.0\.1:\d+\/d\/\S+\//.test(o.out) && performance.now() - t0 < ms) await Bun.sleep(20);
    return /http:\/\/127\.0\.0\.1:\d+\/d\/\S+\//.exec(o.out)?.[0];
  };

  test('specfit <name> creates design.md from a one-line template, serves it, and exits on SIGTERM', async () => {
    const child = cli(['booking', '--no-open', '--port', '0']);
    const o = collect(child);
    const url = await untilUrl(o);
    expect(url).toBeDefined();
    expect(readFileSync(join(root, 'design', 'booking', 'design.md'), 'utf8')).toBe('# booking\n');
    const r = await fetch(`${url}api/doc`);
    expect(((await r.json()) as any).doc.title).toBe('booking');
    child.kill('SIGTERM');
    expect(await exitsWithin(child, 5000)).toBe(0);
    expect(alive(child.pid!)).toBe(false);
  });

  const untilHome = async (o: { out: string }, ms = 8000) => {
    const t0 = performance.now();
    while (!/http:\/\/127\.0\.0\.1:\d+\/\s/.test(o.out) && performance.now() - t0 < ms) await Bun.sleep(20);
    return /http:\/\/127\.0\.0\.1:(\d+)\//.exec(o.out)?.[0];
  };

  test('specfit with no name serves the home page, which lists every design', async () => {
    mkdirSync(join(root, 'design', 'refunds'));
    writeFileSync(join(root, 'design', 'refunds', 'design.md'), '# refunds\n');
    const child = cli(['--no-open', '--port', '0']);
    const o = collect(child);
    const url = await untilHome(o);
    expect(url).toBeDefined();
    const list = (await (await fetch(`${url}api/designs`)).json()) as { designs: { name: string }[] };
    expect(list.designs.map(d => d.name).sort()).toEqual(['coffee', 'refunds']);
    child.kill('SIGINT');
    expect(await exitsWithin(child, 5000)).toBe(0);
  });

  test('specfit with no name and no design opens an empty home and creates nothing', async () => {
    rmSync(join(root, 'design'), { recursive: true });
    const child = cli(['--no-open', '--port', '0']);
    const o = collect(child);
    const url = await untilHome(o);
    expect(url).toBeDefined();
    expect(((await (await fetch(`${url}api/designs`)).json()) as { designs: unknown[] }).designs).toEqual([]);
    expect(existsSync(join(root, 'design'))).toBe(false);
    child.kill('SIGINT');
    expect(await exitsWithin(child, 5000)).toBe(0);
  });

  test('specfit moves designs an older build kept in <home>/design/<name> up one level, but not with --here', async () => {
    const home = join(root, 'design');
    mkdirSync(join(home, 'design'));
    cpSync(join(home, 'coffee'), join(home, 'design', 'old'), { recursive: true });
    rmSync(join(home, 'coffee'), { recursive: true });
    const here = cli(['--here', '--no-open', '--port', '0'], root);
    const oh = collect(here);
    await untilHome(oh);
    here.kill('SIGINT');
    await exitsWithin(here, 5000);
    // With --here the old nesting is left alone.
    expect(existsSync(join(home, 'design', 'old', 'design.md'))).toBe(true);
    const child = cli(['--no-open', '--port', '0']);
    const o = collect(child);
    await untilHome(o);
    child.kill('SIGINT');
    await exitsWithin(child, 5000);
    expect(existsSync(join(home, 'old', 'design.md'))).toBe(true);
    expect(o.out).toContain('Moved design/old');
  });

  test('specfit refuses a name that is not a plain directory name', async () => {
    const child = cli(['../escape', '--no-open']);
    const o = collect(child);
    expect(await exitsWithin(child, 5000)).toBe(1);
    expect(o.out).toContain('name');
    expect(existsSync(join(root, 'escape'))).toBe(false);
  });
});
