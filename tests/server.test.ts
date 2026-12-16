import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';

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

const start = (port = 0) => (server = startServer({ root, name: 'coffee', port }));
const get = async (path: string) => {
  const r = await fetch(server!.url + path);
  return { status: r.status, body: (await r.json()) as any };
};
const send = async (method: string, path: string, body?: unknown, origin: string | null = server!.url) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (origin !== null) headers.origin = origin;
  const r = await fetch(server!.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as any) : null };
};

/** Subscribes to /api/events and collects the events as they arrive. */
async function subscribe() {
  const ac = new AbortController();
  const res = await fetch(server!.url + '/api/events', { signal: ac.signal });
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
    const r = await fetch(server!.url + '/api/doc', { headers: { host: 'evil.example' } });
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
    const bad = await fetch(server!.url + '/api/comments', { method: 'POST', headers: { origin: server!.url }, body: '{nope' });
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
    const woff = await fetch(server!.url + '/fonts/geist/Geist-Variable.woff2');
    expect(woff.status).toBe(200);
    expect(woff.headers.get('content-type')).toBe('font/woff2');
    expect(new TextDecoder().decode((await woff.arrayBuffer()).slice(0, 4))).toBe('wOF2');
    expect((await fetch(server!.url + '/fonts/newsreader/Newsreader-Variable.ttf')).headers.get('content-type')).toBe('font/ttf');
    expect((await fetch(server!.url + '/fonts/geist/OFL.txt')).status).toBe(404);
    expect((await fetch(server!.url + '/fonts/geist/nope.woff2')).status).toBe(404);
    expect((await fetch(server!.url + '/fonts/../server.ts')).status).toBe(404);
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

  test('POST /api/apply and /api/import are not wired yet (501)', async () => {
    start();
    expect((await send('POST', '/api/apply', {})).status).toBe(501);
    expect((await send('POST', '/api/import', {})).status).toBe(501);
  });

  test('GET / serves the page', async () => {
    start();
    const r = await fetch(server!.url + '/');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    const html = await r.text();
    expect(html).toContain('Specfit');
    // the bundled page: ui/main.ts inlined, with the styles
    expect(html).toContain('<div id="app"></div><script type="module">');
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
    const child = spawn(process.execPath, [join(import.meta.dir, 'server-child.ts'), root, 'coffee'], { stdio: ['ignore', 'pipe', 'inherit'] });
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

describe('specfit command', () => {
  const cli = (args: string[], cwd = root) =>
    spawn(process.execPath, [bin, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
  const collect = (child: ReturnType<typeof spawn>) => {
    const o = { out: '' };
    child.stdout!.on('data', d => (o.out += d));
    child.stderr!.on('data', d => (o.out += d));
    return o;
  };
  const untilUrl = async (o: { out: string }, ms = 8000) => {
    const t0 = performance.now();
    while (!/http:\/\/127\.0\.0\.1:\d+/.test(o.out) && performance.now() - t0 < ms) await Bun.sleep(20);
    return /http:\/\/127\.0\.0\.1:\d+/.exec(o.out)?.[0];
  };

  test('specfit <name> creates design.md from a one-line template, serves it, and exits on SIGTERM', async () => {
    const child = cli(['booking', '--no-open', '--port', '0']);
    const o = collect(child);
    const url = await untilUrl(o);
    expect(url).toBeDefined();
    expect(readFileSync(join(root, 'design', 'booking', 'design.md'), 'utf8')).toBe('# booking\n');
    const r = await fetch(`${url}/api/doc`);
    expect(((await r.json()) as any).doc.title).toBe('booking');
    child.kill('SIGTERM');
    expect(await exitsWithin(child, 5000)).toBe(0);
    expect(alive(child.pid!)).toBe(false);
  });

  test('specfit with no name opens the only design', async () => {
    const child = cli(['--no-open', '--port', '0']);
    const o = collect(child);
    const url = await untilUrl(o);
    expect(url).toBeDefined();
    expect(o.out).toContain('coffee');
    child.kill('SIGINT');
    expect(await exitsWithin(child, 5000)).toBe(0);
  });

  test('specfit with no name and several designs lists them', async () => {
    mkdirSync(join(root, 'design', 'refunds'));
    writeFileSync(join(root, 'design', 'refunds', 'design.md'), '# refunds\n');
    const child = cli(['--no-open']);
    const o = collect(child);
    expect(await exitsWithin(child, 5000)).toBe(0);
    expect(o.out).toContain('coffee');
    expect(o.out).toContain('refunds');
    expect(o.out).not.toMatch(/http:\/\//);
  });

  test('specfit with no name and no design says how to start one', async () => {
    rmSync(join(root, 'design'), { recursive: true });
    const child = cli(['--no-open']);
    const o = collect(child);
    expect(await exitsWithin(child, 5000)).toBe(1);
    expect(o.out).toContain('specfit <name>');
    expect(existsSync(join(root, 'design'))).toBe(false);
  });

  test('specfit refuses a name that is not a plain directory name', async () => {
    const child = cli(['../escape', '--no-open']);
    const o = collect(child);
    expect(await exitsWithin(child, 5000)).toBe(1);
    expect(o.out).toContain('name');
    expect(existsSync(join(root, 'escape'))).toBe(false);
  });
});
