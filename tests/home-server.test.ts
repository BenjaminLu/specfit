// The server's own routes, the ones that are about the folder and not one design:
// the home page, the list, New, Import and the ping the CLI uses to find a running Specfit.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { startServer } from '../src/server.ts';

let root: string;
let home: string;
let server: { url: string; stop(): Promise<void> } | undefined;
const children: ChildProcess[] = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-homesrv-')));
  home = join(root, 'home');
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const c of children.splice(0)) c.kill('SIGTERM');
  rmSync(root, { recursive: true, force: true });
});

const start = (h = home) => (server = startServer({ home: h, port: 0 }));
const origin = () => new URL(server!.url).origin;
const post = (path: string, body: unknown, from: string | null = origin()) =>
  fetch(origin() + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(from ? { origin: from } : {}) }, body: JSON.stringify(body) });
const upload = (name: string, bytes: string, fields: Record<string, string> = {}) => {
  const form = new FormData();
  form.set('file', new File([bytes], name));
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return fetch(`${origin()}/api/designs/import`, { method: 'POST', headers: { origin: origin() }, body: form });
};

describe('GET /api/designs, /api/ping and the page', () => {
  test('the list, the home it is in, and a ping that names the real path of the home', async () => {
    mkdirSync(join(home, 'coffee'), { recursive: true });
    writeFileSync(join(home, 'coffee', 'design.md'), '# 咖啡\n');
    start();
    const r = await fetch(`${origin()}/api/designs`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { home: string; designs: { name: string; title: string }[] };
    expect(body.home).toBe(home);
    expect(body.designs.map(d => [d.name, d.title])).toEqual([['coffee', '咖啡']]);
    expect(await (await fetch(`${origin()}/api/ping`)).json()).toEqual({ app: 'specfit', home });
  });

  test('reading the list writes nothing, not even the home folder', async () => {
    start();
    expect(((await (await fetch(`${origin()}/api/designs`)).json()) as { designs: unknown[] }).designs).toEqual([]);
    expect(existsSync(home)).toBe(false);
  });

  test('ping compares by real path: a link to the home is the same home', async () => {
    mkdirSync(home);
    symlinkSync(home, join(root, 'link'));
    start(join(root, 'link'));
    expect(((await (await fetch(`${origin()}/api/ping`)).json()) as { home: string }).home).toBe(home);
  });

  test('the page is served at / and a method it does not answer is 405, not a design 404', async () => {
    start();
    const page = await fetch(`${origin()}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="home">');
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) {
      const r = await fetch(`${origin()}/`, { method, headers: { origin: origin() } });
      expect([method, r.status, r.headers.get('allow')]).toEqual([method, 405, 'GET']);
    }
    expect((await fetch(`${origin()}/api/designs`, { method: 'DELETE', headers: { origin: origin() } })).status).toBe(405);
  });

  test('the host and origin checks cover the home routes too', async () => {
    start();
    const port = new URL(server!.url).port;
    expect((await fetch(`${origin()}/`, { headers: { host: `evil.example:${port}` } })).status).toBe(403);
    expect((await fetch(`${origin()}/api/designs`, { headers: { host: `evil.example:${port}` } })).status).toBe(403);
    expect((await post('/api/designs', { name: 'x' }, null)).status).toBe(403);
    expect((await post('/api/designs', { name: 'x' }, 'http://evil.example')).status).toBe(403);
    expect(existsSync(home)).toBe(false);
  });
});

describe('POST /api/designs/trash', () => {
  test('an open design is closed and moved to .trash; the name can be used again', async () => {
    start();
    expect((await post('/api/designs', { name: 'tea' })).status).toBe(201);
    expect((await fetch(`${server!.url}d/tea/api/doc`)).status).toBe(200);
    const r = await post('/api/designs/trash', { name: 'tea' });
    const body = (await r.json()) as { name: string; trash: string };
    expect([r.status, body.name]).toEqual([200, 'tea']);
    expect(body.trash).toMatch(/\.trash\/tea-\d{8}-\d{6}$/);
    expect(existsSync(join(home, 'tea'))).toBe(false);
    expect(readdirSync(join(home, '.trash'))).toHaveLength(1);
    expect((await fetch(`${server!.url}d/tea/api/doc`)).status).toBe(404);
    expect(((await (await fetch(`${server!.url}api/designs`)).json()) as { designs: unknown[] }).designs).toEqual([]);
    expect((await post('/api/designs', { name: 'tea' })).status).toBe(201);
  });

  test('none such is 404, a bad name 400, one an agent works on 409, and only from the page', async () => {
    start();
    expect((await post('/api/designs/trash', { name: 'none' })).status).toBe(404);
    expect((await post('/api/designs/trash', { name: '../x' })).status).toBe(400);
    expect((await post('/api/designs', { name: 'busy' })).status).toBe(201);
    writeFileSync(join(home, 'busy', '.round.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const r = await post('/api/designs/trash', { name: 'busy' });
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([409, expect.stringContaining('agent is working on it')]);
    expect((await post('/api/designs/trash', { name: 'busy' }, null)).status).toBe(403);
    expect(existsSync(join(home, 'busy', 'design.md'))).toBe(true);
  });
});

describe('POST /api/designs', () => {
  test('makes the design (and the home, when it was missing) and opens it', async () => {
    start();
    const r = await post('/api/designs', { name: 'tea' });
    expect([r.status, await r.json()]).toEqual([201, { name: 'tea' }]);
    expect(readFileSync(join(home, 'tea', 'design.md'), 'utf8')).toBe('# tea\n');
    expect((await fetch(`${server!.url}d/tea/api/doc`)).status).toBe(200);
  });

  test('a taken name is 409, and a plain folder of that name is taken too', async () => {
    mkdirSync(join(home, 'plain'), { recursive: true });
    start();
    expect((await post('/api/designs', { name: 'tea' })).status).toBe(201);
    expect((await post('/api/designs', { name: 'tea' })).status).toBe(409);
    expect((await post('/api/designs', { name: 'plain' })).status).toBe(409);
    expect(readdirSync(join(home, 'plain'))).toEqual([]);
  });

  test('an invalid name is 400 and the message says what is allowed', async () => {
    start();
    for (const name of ['', '.hidden', 'a/b', '..', 'a b', '../x', 'x́'.normalize('NFD') + '\0']) {
      const r = await post('/api/designs', { name });
      const err = ((await r.json()) as { error: string }).error;
      expect([name, r.status]).toEqual([name, 400]);
      expect(err).toContain('letters, digits');
    }
    expect((await post('/api/designs', { name: 5 })).status).toBe(400);
    expect((await post('/api/designs', {})).status).toBe(400);
    expect(existsSync(home) ? readdirSync(home) : []).toEqual([]);
  });

  test('two requests at once for one name: one 201, one 409', async () => {
    start();
    const rs = await Promise.all(Array.from({ length: 6 }, () => post('/api/designs', { name: 'race' })));
    expect(rs.map(r => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    expect(readFileSync(join(home, 'race', 'design.md'), 'utf8')).toBe('# race\n');
  });
});

describe('POST /api/designs/import', () => {
  test('a refused document leaves no design behind, so the same name can be tried again', async () => {
    start();
    const bad = await upload('spec.docx', 'PK', { name: 'prd' });
    expect(bad.status).toBe(415);
    expect(existsSync(join(home, 'prd'))).toBe(false);
    const empty = await upload('spec.md', '   \n', { name: 'prd' });
    expect(empty.status).toBe(400);
    expect(existsSync(join(home, 'prd'))).toBe(false);
    expect(((await (await fetch(`${origin()}/api/designs`)).json()) as { designs: unknown[] }).designs).toEqual([]);
    expect((await post('/api/designs', { name: 'prd' })).status).toBe(201);
  });

  test('a bad or taken name is refused before anything is made', async () => {
    mkdirSync(join(home, 'prd'), { recursive: true });
    writeFileSync(join(home, 'prd', 'design.md'), '# mine\n');
    start();
    expect((await upload('a.md', '# A\n', { name: '../x' })).status).toBe(400);
    const taken = await upload('a.md', '# A\n', { name: 'prd' });
    expect(taken.status).toBe(409);
    expect(readFileSync(join(home, 'prd', 'design.md'), 'utf8')).toBe('# mine\n');
    expect(readdirSync(join(home, 'prd'))).toEqual(['design.md']);
  });

  test('with a name it makes that design; without, it is named after the document; the import then runs in it', async () => {
    mkdirSync(home);
    const fake = join(import.meta.dir, 'fake-agent.ts');
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import-nothing', process.execPath, fake, '--restricted'] } }));
    start();
    const a = await upload('whatever.md', '# Booking rules\n\ntext\n', { name: 'rules' });
    expect(a.status).toBe(202);
    expect(((await a.json()) as { name: string }).name).toBe('rules');
    const b = await upload('whatever.md', '# Booking rules\n\ntext\n');
    expect(b.status).toBe(202);
    expect(((await b.json()) as { name: string }).name).toBe('Booking-rules');
    for (const n of ['rules', 'Booking-rules']) {
      expect(readFileSync(join(home, n, 'design.md'), 'utf8')).toContain('Booking rules');
      expect(existsSync(join(home, n, 'source', 'whatever.md'))).toBe(true);
    }
  });
});

describe('POST /api/designs/import with hold', () => {
  test('hold=1 makes the design and converts the document but starts no agent; go then runs it', async () => {
    mkdirSync(home);
    const fake = join(import.meta.dir, 'fake-agent.ts');
    const rec = join(root, 'ran.txt');
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import-nothing', `FAKE_RECORD=${rec}`, process.execPath, fake, '--restricted'] } }));
    start();
    const a = await upload('rules.md', '# Booking rules\n\ntext\n', { name: 'rules', hold: '1' });
    expect(a.status).toBe(202);
    expect(await a.json()).toMatchObject({ name: 'rules', held: true });
    expect(readFileSync(join(home, 'rules', 'design.md'), 'utf8')).toContain('Booking rules');
    await Bun.sleep(300);
    expect(existsSync(rec)).toBe(false);
    const go = await fetch(`${origin()}/d/rules/api/import/go`, { method: 'POST', headers: { origin: origin() } });
    expect(go.status).toBe(202);
    for (let i = 0; i < 100 && !existsSync(rec); i++) await Bun.sleep(50);
    expect(existsSync(rec)).toBe(true);
  });
});

describe('R5 an import whose agent stage never ran', () => {
  test('a held import lost with its server is offered again from the document kept, and runs as the round', async () => {
    mkdirSync(home);
    const fake = join(import.meta.dir, 'fake-agent.ts');
    const rec = join(root, 'ran.txt');
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import-nothing', `FAKE_RECORD=${rec}`, process.execPath, fake, '--restricted'] } }));
    start();
    expect((await upload('rules.md', '# Booking rules\n\ntext\n', { name: 'rules', hold: '1' })).status).toBe(202);
    await server!.stop();
    start();
    const doc = (await (await fetch(`${origin()}/d/rules/api/doc`)).json()) as { importAgain: string | null };
    expect(doc.importAgain).toBe('source/rules.md');
    expect((await fetch(`${origin()}/d/rules/api/import/go`, { method: 'POST', headers: { origin: origin() } })).status).toBe(409);
    const again = await fetch(`${origin()}/d/rules/api/import/again`, { method: 'POST', headers: { origin: origin() } });
    expect(again.status).toBe(202);
    for (let i = 0; i < 100 && !existsSync(rec); i++) await Bun.sleep(50);
    expect(readFileSync(rec, 'utf8')).toContain('rules.md');
  });

  test('a design with nothing imported has nothing to run again', async () => {
    mkdirSync(join(home, 'blank'), { recursive: true });
    writeFileSync(join(home, 'blank', 'design.md'), '# blank\n');
    start();
    expect(((await (await fetch(`${origin()}/d/blank/api/doc`)).json()) as { importAgain: string | null }).importAgain).toBeNull();
    expect((await fetch(`${origin()}/d/blank/api/import/again`, { method: 'POST', headers: { origin: origin() } })).status).toBe(409);
  });
});

describe('POST /api/designs/import with a Confluence address', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const send = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return fetch(`${origin()}/api/designs/import`, { method: 'POST', headers: { origin: origin() }, body: form });
  };

  test('a public page is read on the server and imported like a file, named after its title; the address is not kept', async () => {
    mkdirSync(home);
    const fake = join(import.meta.dir, 'fake-agent.ts');
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import-nothing', process.execPath, fake, '--restricted'] } }));
    const asked: string[] = [];
    globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
      const url = String(u instanceof Request ? u.url : u);
      if (!url.startsWith('https://acme.atlassian.net/')) return realFetch(u as string, init);
      asked.push(url);
      return Response.json({ id: '123', title: 'Booking rules', body: { export_view: { value: '<p>A class holds 8.</p>' } } });
    }) as typeof fetch;
    start();
    const r = await send({ address: 'https://acme.atlassian.net/wiki/spaces/AE/pages/123/Booking+rules' });
    expect(r.status).toBe(202);
    const { name } = (await r.json()) as { name: string };
    expect(name).toBe('Booking-rules');
    expect(asked).toEqual(['https://acme.atlassian.net/wiki/api/v2/pages/123?body-format=export_view']);
    expect(readFileSync(join(home, name, 'design.md'), 'utf8')).toContain('A class holds 8.');
    expect(readdirSync(join(home, name, 'source'))).toEqual(['confluence-123.html']);
  });

  test('R4 a page whose version is known is kept as that version, and followed from it', async () => {
    mkdirSync(home);
    const fake = join(import.meta.dir, 'fake-agent.ts');
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import-nothing', process.execPath, fake, '--restricted'] } }));
    globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
      const url = String(u instanceof Request ? u.url : u);
      if (!url.startsWith('https://acme.atlassian.net/')) return realFetch(u as string, init);
      return Response.json({ id: '123', title: 'Booking rules', version: { number: 7 }, body: { export_view: { value: '<p>A class holds 8.</p>' } } });
    }) as typeof fetch;
    start();
    const address = 'https://acme.atlassian.net/wiki/spaces/AE/pages/123/Booking+rules';
    const r = await send({ address });
    expect(r.status).toBe(202);
    const { name } = (await r.json()) as { name: string };
    expect(readdirSync(join(home, name, 'source'))).toEqual(['confluence-123-v7.html']);
    const local = JSON.parse(readFileSync(join(home, name, '.local.json'), 'utf8')) as { refs: { url: string; seen?: unknown }[] };
    expect(local.refs.find(x => x.url === address)?.seen).toEqual({ version: 7, source: 'source/confluence-123-v7.html' });
  });

  test('an address that is not a Confluence page is refused, and nothing is made', async () => {
    start();
    const r = await send({ address: 'https://example.com/doc', name: 'prd' });
    expect(r.status).toBe(415);
    expect(((await r.json()) as { error: string }).error).toContain('Confluence Cloud');
    expect(existsSync(join(home, 'prd'))).toBe(false);
  });
});

describe('the CLI reuses a Specfit that is already running', () => {
  const bin = join(import.meta.dir, '../bin/specfit.ts');
  const env = () => ({ ...process.env, HOME: join(root, 'me'), SPECFIT_HOME: home });
  const freePort = async () => {
    const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const p = s.port!;
    await s.stop(true);
    return p;
  };
  const run = (args: string[]) => {
    const c = spawn(process.execPath, [bin, ...args, '--no-open'], { env: env(), cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(c);
    return c;
  };
  const firstLine = (c: ChildProcess) => new Promise<string>(res => createInterface({ input: c.stdout! }).once('line', res));
  const exit = (c: ChildProcess) => new Promise<number | null>(res => c.once('exit', res));

  test('a second specfit reuses the first', async () => {
    const port = await freePort();
    const first = run(['--port', String(port)]);
    expect(await firstLine(first)).toContain(`http://127.0.0.1:${port}/`);

    const second = run(['coffee', '--port', String(port)]);
    let out = '';
    second.stdout!.on('data', d => (out += d));
    expect(await exit(second)).toBe(0);
    expect(out).toContain(`http://127.0.0.1:${port}/d/coffee/`);
    // It made the design, and the running server serves it.
    expect(readFileSync(join(home, 'coffee', 'design.md'), 'utf8')).toBe('# coffee\n');
    expect((await fetch(`http://127.0.0.1:${port}/d/coffee/api/doc`)).status).toBe(200);
    // With no name it reuses it too.
    const third = run(['--port', String(port)]);
    let out3 = '';
    third.stdout!.on('data', d => (out3 += d));
    expect(await exit(third)).toBe(0);
    expect(out3).toContain(`http://127.0.0.1:${port}/`);
  }, 30_000);

  test('a Specfit with another home, or something that is not Specfit, is not reused: the next port is', async () => {
    const port = await freePort();
    const other = startServer({ home: join(root, 'other'), port });
    try {
      const c = run(['--port', String(port)]);
      expect(await firstLine(c)).toContain(`http://127.0.0.1:${port + 1}/`);
      c.kill('SIGTERM');
    } finally {
      await other.stop();
    }
    const port2 = await freePort();
    const plain = Bun.serve({ port: port2, hostname: '127.0.0.1', fetch: () => new Response('hello') });
    try {
      const c = run(['--port', String(port2)]);
      expect(await firstLine(c)).toContain(`http://127.0.0.1:${port2 + 1}/`);
      c.kill('SIGTERM');
    } finally {
      await plain.stop(true);
    }
  }, 30_000);
});
