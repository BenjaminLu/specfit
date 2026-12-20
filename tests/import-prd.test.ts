// Import says what the document is: a PRD is kept as a source and a reference, and design.md
// starts with only its title; a design spec imports as before. Several repos at once.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLinks } from '../src/link.ts';
import { readPrd, writePrd } from '../src/prd.ts';
import { readRefs, setSeen } from '../src/refs.ts';
import type { Page } from '../src/confluence.ts';
import type { Pages } from '../src/upstream.ts';
import { sourceMacro } from '../src/source-macro.ts';
import { startServer } from '../src/server.ts';
import { originOf } from './urls.ts';

const prdMd = join(import.meta.dir, '../fixtures/import/prd.md');
const fake = join(import.meta.dir, 'fake-agent.ts');
const bin = join(import.meta.dir, '../bin/specfit.ts');

let root: string;
let home: string;
let server: { url: string; stop(): Promise<void> } | undefined;
const git = (cwd: string, ...a: string[]) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });
function makeRepo(name: string, branches: string[] = []) {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'x');
  for (const b of branches) git(dir, 'branch', b);
  return dir;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-import-prd-')));
  home = join(root, 'home');
  mkdirSync(home);
  // A run of the agent would crash: a PRD import runs none.
  writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=crash', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

const startHome = (pages?: Pages) => (server = startServer({ home, port: 0, pages }));
const importForm = (fields: [string, string][], file?: { name: string; text: string }) => {
  const f = new FormData();
  if (file) f.append('file', new File([file.text], file.name, { type: 'text/markdown' }));
  for (const [k, v] of fields) f.append(k, v);
  return fetch(`${server!.url}api/designs/import`, { method: 'POST', headers: { origin: originOf(server!.url) }, body: f });
};

test('a PRD import keeps the title and the references, writes prd.json and runs no agent', async () => {
  startHome();
  const r = await importForm([['kind', 'prd']], { name: 'prd.md', text: readFileSync(prdMd, 'utf8') });
  expect(r.status).toBe(202);
  const body = (await r.json()) as { name: string; prd?: boolean };
  expect(body.prd).toBe(true);
  const dir = join(home, body.name);
  const md = readFileSync(join(dir, 'design.md'), 'utf8');
  expect(md.trim().split('\n')[0]).toMatch(/^# \S/);
  expect(md).not.toContain('```');
  expect(md.split('\n').filter(l => l.trim()).length).toBe(1);
  expect(readPrd(dir)).toEqual({ sources: ['source/prd.md'], pieces: null, scope: null, generated: null });
  await Bun.sleep(300);
  const doc = (await (await fetch(`${server!.url}d/${encodeURIComponent(body.name)}/api/doc`)).json()) as { import: unknown };
  expect(doc.import).toBeNull();
});

test('two repo rows link both, each on its branch; an empty row is none', async () => {
  const a = makeRepo('svc-a');
  const b = makeRepo('svc-b', ['feat-x']);
  startHome();
  const r = await importForm(
    [['kind', 'prd'], ['repo', a], ['branch', ''], ['repo', b], ['branch', 'feat-x'], ['repo', ''], ['branch', '']],
    { name: 'prd.md', text: '# Group booking\n\nText.\n' },
  );
  expect(r.status).toBe(202);
  const dir = join(home, ((await r.json()) as { name: string }).name);
  expect(readLinks(dir)).toEqual([{ repo: a, branch: 'main' }, { repo: b, branch: 'feat-x' }]);
  const md = readFileSync(join(dir, 'design.md'), 'utf8');
  expect(md).toContain('- Repo: `svc-a` @ `main`');
  expect(md).toContain('- Repo: `svc-b` @ `feat-x`');
});

test('a Confluence address imported as a PRD is kept as a PRD reference', async () => {
  const real = globalThis.fetch;
  const url = 'https://acme.atlassian.net/wiki/spaces/PM/pages/123/Booking+rules';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input);
    if (!u.startsWith('https://acme.atlassian.net/')) return real(input, init);
    return new Response(JSON.stringify({ id: '123', title: 'Booking rules', body: { export_view: { value: '<p>Groups of up to six.</p>' } } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    startHome();
    const r = await importForm([['kind', 'prd'], ['address', url]]);
    expect(r.status).toBe(202);
    const dir = join(home, ((await r.json()) as { name: string }).name);
    expect(readRefs(dir)).toEqual([{ url, kind: 'page', role: 'prd', follow: true }]);
    expect(readFileSync(join(dir, 'design.md'), 'utf8')).toContain(`- PRD: [acme.atlassian.net/…/123/Booking+rules](${url})`);
  } finally {
    globalThis.fetch = real;
  }
});

test('specfit import --prd with two repos, each --branch after its --repo', () => {
  const a = makeRepo('svc-a');
  const b = makeRepo('svc-b', ['x']);
  const env = { ...process.env, HOME: root, SPECFIT_HOME: home };
  const r = spawnSync(process.execPath, [bin, 'import', prdMd, '--prd', '--name', 'g', '--repo', a, '--repo', b, '--branch', 'x'], { cwd: root, env, encoding: 'utf8', timeout: 20_000 });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('Kept as a PRD');
  expect(readLinks(join(home, 'g'))).toEqual([{ repo: a, branch: 'main' }, { repo: b, branch: 'x' }]);
  expect(readPrd(join(home, 'g'))?.sources).toEqual(['source/prd.md']);
  const first = spawnSync(process.execPath, [bin, 'import', prdMd, '--branch', 'x', '--repo', a], { cwd: root, env, encoding: 'utf8' });
  expect(first.status).toBe(1);
  expect(first.stderr).toContain('--branch goes with the --repo before it');
  expect(existsSync(join(home, 'prd'))).toBe(false);
});

test("the doc view says where a PRD design stands; it offers no import over it", async () => {
  startHome();
  const r = await importForm([['kind', 'prd']], { name: 'prd.md', text: '# Group booking\n\nText.\n' });
  const name = ((await r.json()) as { name: string }).name;
  const at = `${server!.url}d/${encodeURIComponent(name)}/`;
  const d = (await (await fetch(`${at}api/doc`)).json()) as { prd: any; importable: boolean };
  expect(d.prd).toEqual({ stage: 'scope', text: '# Group booking\n\nText.', pieces: null, scope: null, generated: null, proposing: false, error: null, added: [], changed: false });
  expect(d.importable).toBe(false);
  const f = new FormData();
  f.append('file', new File(['# Other\n'], 'o.md'));
  const again = await fetch(`${at}api/import`, { method: 'POST', headers: { origin: originOf(server!.url) }, body: f });
  expect(again.status).toBe(409);
  // A design that is no PRD has none.
  const other = await importForm([['kind', 'design']], { name: 'x.md', text: '# Plain\n' });
  expect(other.status).toBe(202);
});

test('POST /api/prd/propose: the pieces come, and the page hears prd as it starts and ends', async () => {
  writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=scope', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  startHome();
  const r = await importForm([['kind', 'prd']], { name: 'prd.md', text: '# Group booking\n\nText.\n' });
  const name = ((await r.json()) as { name: string }).name;
  const at = `${server!.url}d/${encodeURIComponent(name)}/`;
  const go = await fetch(`${at}api/prd/propose`, { method: 'POST', headers: { origin: originOf(server!.url) } });
  expect(go.status).toBe(202);
  expect(((await go.json()) as { proposing: boolean }).proposing).toBe(true);
  const again = await fetch(`${at}api/prd/propose`, { method: 'POST', headers: { origin: originOf(server!.url) } });
  expect(again.status).toBe(409);
  let d: any;
  for (let i = 0; i < 200; i++) {
    d = await (await fetch(`${at}api/doc`)).json();
    if (!d.prd.proposing) break;
    await Bun.sleep(50);
  }
  expect(d.prd.error).toBeNull();
  expect(d.prd.pieces.map((p: { id: string }) => p.id)).toEqual(['booking-api', 'seat-data', 'booking-ui']);
});

test('a failed proposal says why, and can be asked again', async () => {
  startHome();
  const r = await importForm([['kind', 'prd']], { name: 'prd.md', text: '# Group booking\n\nText.\n' });
  const name = ((await r.json()) as { name: string }).name;
  const at = `${server!.url}d/${encodeURIComponent(name)}/`;
  await fetch(`${at}api/prd/propose`, { method: 'POST', headers: { origin: originOf(server!.url) } });
  let d: any;
  for (let i = 0; i < 200; i++) {
    d = await (await fetch(`${at}api/doc`)).json();
    if (!d.prd.proposing) break;
    await Bun.sleep(50);
  }
  expect(d.prd.error.reason).toBe('agent');
  expect(d.prd.pieces).toBeNull();
  expect((await fetch(`${at}api/prd/propose`, { method: 'POST', headers: { origin: originOf(server!.url) } })).status).toBe(202);
});

describe('POST /api/prd/scope', () => {
  const ready = async (mode: string) => {
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', `FAKE_AGENT=${mode}`, process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
    startHome();
    const r = await importForm([['kind', 'prd']], { name: 'prd.md', text: '# Group booking\n\nText.\n' });
    const name = ((await r.json()) as { name: string }).name;
    const dir = join(home, name);
    const s = readPrd(dir)!;
    writePrd(dir, { ...s, pieces: [{ id: 'booking-api', title: 'Booking API', summary: 'Create and cancel' }, { id: 'ui', title: 'UI', summary: 'The button' }] });
    return { dir, at: `${server!.url}d/${encodeURIComponent(name)}/` };
  };
  const post = (at: string, b: unknown) => fetch(`${at}api/prd/scope`, { method: 'POST', headers: { origin: originOf(server!.url), 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const settle = async (at: string) => {
    let d: any;
    for (let i = 0; i < 300; i++) {
      d = await (await fetch(`${at}api/doc`)).json();
      if (d.prd.stage !== 'generating') return d;
      await Bun.sleep(50);
    }
    return d;
  };

  test('a pick starts the round; the design is written, and the stage says designed', async () => {
    const { dir, at } = await ready('generate');
    const r = await post(at, { picked: ['booking-api'], note: 'Only the API' });
    expect(r.status).toBe(202);
    expect(((await r.json()) as { stage: string }).stage).toBe('generating');
    expect((await post(at, { picked: ['booking-api'], note: '' })).status).toBe(409);
    const d = await settle(at);
    expect(d.prd.stage).toBe('designed');
    expect(d.prd.scope).toEqual({ picked: ['booking-api'], note: 'Only the API' });
    expect(readFileSync(join(dir, 'design.md'), 'utf8')).toContain('```flow id=booking-flow');
    expect(d.history.at(-1).note).toBe('generate');
  });

  test('unknown pieces and an empty pick are 400; a note alone is a scope', async () => {
    const { at } = await ready('crash');
    expect((await post(at, { picked: ['nope'], note: '' })).status).toBe(400);
    expect((await post(at, { picked: [], note: '  ' })).status).toBe(400);
    expect((await post(at, { picked: [], note: 'The API only' })).status).toBe(202);
    const d = await settle(at);
    // The agent failed: back to the scope, with the reason and the scope kept.
    expect(d.prd.stage).toBe('scope');
    expect(d.prd.error.reason).toBe('agent');
    expect(d.prd.scope).toEqual({ picked: [], note: 'The API only' });
  });
});

test('POST /api/prd/regenerate: a PRD that is not a Confluence page is kept as a link, and the design is written again', async () => {
  writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=generate', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  startHome();
  const r = await importForm([['kind', 'prd']], { name: 'prd.md', text: '# Group booking\n\nText.\n' });
  const name = ((await r.json()) as { name: string }).name;
  const dir = join(home, name);
  const at = `${server!.url}d/${encodeURIComponent(name)}/`;
  const send = (path: string, b: unknown) => fetch(`${at}${path}`, { method: 'POST', headers: { origin: originOf(server!.url), 'content-type': 'application/json' }, body: JSON.stringify(b) });
  expect((await send('api/prd/regenerate', {})).status).toBe(400);
  writePrd(dir, { ...readPrd(dir)!, pieces: [{ id: 'a', title: 'A', summary: 'a' }, { id: 'b', title: 'B', summary: 'b' }] });
  expect((await send('api/prd/scope', { picked: ['a'], note: '' })).status).toBe(202);
  const settle = async () => {
    let d: any;
    for (let i = 0; i < 300; i++) {
      d = await (await fetch(`${at}api/doc`)).json();
      if (d.prd.stage !== 'generating') return d;
      await Bun.sleep(50);
    }
    return d;
  };
  let d = await settle();
  expect(d.prd.stage).toBe('designed');
  expect(d.prd.changed).toBe(false);
  expect((await send('api/refs', { url: 'https://example.com/prd-v2', prd: true })).status).toBe(201);
  d = await (await fetch(`${at}api/doc`)).json();
  expect(d.prd.changed).toBe(true);
  expect(d.prd.added).toEqual(['https://example.com/prd-v2']);
  const go = await send('api/prd/regenerate', {});
  expect(go.status).toBe(202);
  expect(((await go.json()) as { notes: string[] }).notes).toEqual(['https://example.com/prd-v2: kept as a link, not read (only Confluence pages are read)']);
  d = await settle();
  expect(d.prd.stage).toBe('designed');
  expect(d.prd.changed).toBe(false);
  expect(d.history.at(-1).note).toBe('regenerate');
});

test('a regenerate takes the PRD pages in: each one is seen at the version just read, with no newer one left to review', async () => {
  writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=generate', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  const PRD = 'https://acme.atlassian.net/wiki/spaces/PM/pages/77/Group+booking';
  let version = 3;
  const page = (): Page => ({ title: 'Group booking', input: { filename: 'confluence-77.html', bytes: Buffer.from(`<h1>Group booking</h1><p>Groups of up to ${version + 3}.</p>`) }, images: 0, macros: [], version, design: null });
  startHome({ read: async () => page(), version: async () => version });
  const r = await importForm([['kind', 'prd'], ['address', PRD]]);
  expect(r.status).toBe(202);
  const name = ((await r.json()) as { name: string }).name;
  const dir = join(home, name);
  const at = `${server!.url}d/${encodeURIComponent(name)}/`;
  const send = (path: string, b: unknown) => fetch(`${at}${path}`, { method: 'POST', headers: { origin: originOf(server!.url), 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const settle = async () => {
    let d: any;
    for (let i = 0; i < 300; i++) {
      d = await (await fetch(`${at}api/doc`)).json();
      if (d.prd.stage !== 'generating') return d;
      await Bun.sleep(50);
    }
    return d;
  };
  writePrd(dir, { ...readPrd(dir)!, pieces: [{ id: 'a', title: 'A', summary: 'a' }, { id: 'b', title: 'B', summary: 'b' }] });
  expect((await send('api/prd/scope', { picked: ['a'], note: '' })).status).toBe(202);
  expect((await settle()).prd.stage).toBe('designed');
  // Seen at v3; Confluence has v5 now.
  setSeen(dir, PRD, { version: 3, source: readPrd(dir)!.sources[0]! }, 5);
  version = 5;
  expect((await send('api/prd/regenerate', {})).status).toBe(202);
  const d = await settle();
  expect(d.prd.stage).toBe('designed');
  expect(d.history.at(-1).note).toBe('regenerate');
  const ref = readRefs(dir).find(x => x.url === PRD)!;
  expect(ref.seen?.version).toBe(5);
  expect(ref.latest).toBeUndefined();
  expect(ref.seen!.source).toBe('source/confluence-77-v5.html');
  expect(readFileSync(join(dir, ref.seen!.source), 'utf8')).toContain('Groups of up to 8.');
  // In the same version: the References section shows the version taken in.
  expect(readFileSync(join(dir, 'design.md'), 'utf8')).toContain(`(${PRD}) · v5`);
  // The page offers no "Review changes": nothing newer than what is seen.
  const shown = d.refs.pages.find((p: { url: string }) => p.url === PRD);
  expect(shown.latest).toBeUndefined();
});

test('R7 a design deleted while a regenerate reads its PRD pages: the regenerate stops there, and writes nothing', async () => {
  writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=generate', process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }));
  const PRD = 'https://acme.atlassian.net/wiki/spaces/PM/pages/78/Groups';
  let gate: Promise<void> | null = null;
  let release!: () => void;
  const page = (): Page => ({ title: 'Groups', input: { filename: 'confluence-78.html', bytes: Buffer.from('<h1>Groups</h1><p>Up to six.</p>') }, images: 0, macros: [], version: 3, design: null });
  startHome({ read: async () => (await gate, page()), version: async () => 3 });
  const name = ((await (await importForm([['kind', 'prd'], ['address', PRD]])).json()) as { name: string }).name;
  const dir = join(home, name);
  const at = `${server!.url}d/${encodeURIComponent(name)}/`;
  const send = (path: string, b: unknown) => fetch(`${at}${path}`, { method: 'POST', headers: { origin: originOf(server!.url), 'content-type': 'application/json' }, body: JSON.stringify(b) });
  writePrd(dir, { ...readPrd(dir)!, pieces: [{ id: 'a', title: 'A', summary: 'a' }] });
  expect((await send('api/prd/scope', { picked: ['a'], note: '' })).status).toBe(202);
  for (let i = 0; i < 300 && ((await (await fetch(`${at}api/doc`)).json()) as any).prd.stage === 'generating'; i++) await Bun.sleep(50);
  gate = new Promise<void>(r => (release = r));
  const go = send('api/prd/regenerate', {});
  await Bun.sleep(200);
  const del = await fetch(`${server!.url}api/designs/trash`, { method: 'POST', headers: { origin: originOf(server!.url), 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  expect(del.status).toBe(200);
  release();
  expect((await go).status).toBe(409);
  await Bun.sleep(300);
  expect(existsSync(dir)).toBe(false);
});

test("a page that is a Specfit export is imported as its design.md, whatever the form says: one version, the page a Design reference, no agent", async () => {
  const URL_ = 'https://acme.atlassian.net/wiki/spaces/ENG/pages/2077/Coffee+class+API+design';
  const md = '# Coffee class API\n\n<!-- @id p-goal -->\nBook a class.\n\n```erd id=core\nTable classes {\n  id int [pk]\n}\n```\n';
  const html = `<h1>Coffee class API design</h1>${sourceMacro('coffee-api', 7, md, 'en')}`;
  const page: Page = { title: 'Coffee class API design', input: { filename: 'confluence-2077.html', bytes: Buffer.from(html) }, images: 0, macros: [], version: 14, design: { name: 'coffee-api', version: 7, md } };
  startHome({ read: async () => page, version: async () => 14 });
  const r = await importForm([['kind', 'prd'], ['address', URL_]]);
  expect(r.status).toBe(202);
  const body = (await r.json()) as { name: string; prd?: boolean; version: number };
  expect(body.prd).toBeUndefined();
  const dir = join(home, body.name);
  expect(existsSync(join(dir, 'prd.json'))).toBe(false);
  const text = readFileSync(join(dir, 'design.md'), 'utf8');
  expect(text.startsWith(md)).toBe(true);
  expect(text).toContain(`- Design: [acme.atlassian.net/…/2077/Coffee+class+API+design](${URL_}) · v14`);
  const ref = readRefs(dir);
  expect(ref).toEqual([{ url: URL_, kind: 'page', role: 'design', follow: true, seen: { version: 14, source: 'source/confluence-2077-v14.html', design: 7, name: 'coffee-api' } }]);
  expect(existsSync(join(dir, 'source/confluence-2077-v14.html'))).toBe(true);
  const doc = (await (await fetch(`${server!.url}d/${encodeURIComponent(body.name)}/api/doc`)).json()) as { import: unknown; version: number; history: { note: string }[] };
  // One version past the empty design the home page makes, as every import from there: no agent round after it.
  expect(doc.history.map(h => h.note)).toEqual(['initial', 'import confluence-2077-v14.html · text']);
  expect(body.version).toBe(doc.version);
  await Bun.sleep(300);
  expect(((await (await fetch(`${server!.url}d/${encodeURIComponent(body.name)}/api/doc`)).json()) as { import: unknown }).import).toBeNull();
});
