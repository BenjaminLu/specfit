// The whole loop through the `specfit` command with --here, in a temp git repo, with
// tests/fake-agent.ts as the agent CLI: import a PRD, open the design, comment,
// apply, chat (an answer, then an edit), export. Afterwards git sees changes only
// under design/, the handoff carries what was applied, and nothing of the
// conversation reaches an export.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tildePath } from '../src/home.ts';
import { at, originOf } from './urls.ts';

const bin = join(import.meta.dir, '../bin/specfit.ts');
const fake = join(import.meta.dir, 'fake-agent.ts');
const prd = join(import.meta.dir, '../fixtures/import/prd.md');

const ASK = 'ASK-SENTINEL-2c91';
const EDIT = 'EDIT-SENTINEL-77ad';
const SAY = 'SAY-SENTINEL-b40e';

let root: string;
/** A home folder of its own: nothing here may touch the real ~/Specfit. */
const env = { ...process.env, HOME: join(tmpdir(), 'specfit-e2e-no-home'), SPECFIT_HOME: '' };
const design = (...p: string[]) => join(root, 'design', ...p);
const md = () => readFileSync(design('coffee', 'design.md'), 'utf8');
/** git with none of this machine's config: a global excludesFile could hide what Specfit leaves behind. */
const git = (...a: string[]) =>
  spawnSync('git', ['-C', root, '-c', 'core.excludesFile=/dev/null', ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

/** Points the shared specfit.json at the fake agent in `mode`; extra env goes on the command line through env(1). */
const useFake = (mode: string, env: Record<string, string> = {}) =>
  writeFileSync(
    design('specfit.json'),
    JSON.stringify({ agent: { command: ['env', `FAKE_AGENT=${mode}`, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), process.execPath, fake], loginHint: 'fake login' }, lang: 'en' }),
  );

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'specfit-e2e-'));
  git('init', '-q');
  writeFileSync(join(root, 'README.md'), '# a project\n');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'app.ts'), 'export {};\n');
  git('add', '.');
  expect(git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init').status).toBe(0);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('end to end', () => {
  test('specfit --help names every command, and the command is executable', () => {
    const r = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    for (const c of ['specfit [name]', 'specfit import', 'specfit export', 'specfit skills install']) expect(r.stdout).toContain(c);
    // `bun link` and a package install run the file itself
    expect(statSync(bin).mode & 0o111).toBe(0o111);
  });

  test('import → open → comment → apply → chat → export; git sees design/ only', async () => {
    // 1. import
    mkdirSync(design(), { recursive: true });
    useFake('import');
    const imp = spawnSync(process.execPath, [bin, 'import', prd, '--name', 'coffee', '--here'], { cwd: root, env, encoding: 'utf8', timeout: 20_000 });
    expect(imp.stderr + imp.stdout).toContain('2 to confirm');
    expect(imp.status).toBe(0);
    expect(existsSync(design('coffee', 'source', 'prd.md'))).toBe(true);
    expect(md()).toContain('```sequence id=booking');
    expect(md()).toContain('待確認：名額滿了回哪個狀態碼？');
    expect(existsSync(design('coffee', 'history.json'))).toBe(true);

    // 2. open it
    const child = spawn(process.execPath, [bin, 'coffee', '--here', '--no-open', '--port', '0'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', d => (out += d));
    child.stderr!.on('data', d => (out += d));
    const t0 = performance.now();
    while (!/http:\/\/127\.0\.0\.1:\d+\/d\/coffee\//.test(out) && performance.now() - t0 < 8000) await Bun.sleep(20);
    const url = /http:\/\/127\.0\.0\.1:\d+\/d\/coffee\//.exec(out)?.[0];
    expect(url).toBeDefined();
    const exited = new Promise<number | null>(res => child.on('exit', code => res(code)));
    try {
      expect(readFileSync(design('.gitignore'), 'utf8')).toBe('*/.chat/\n*/.round.lock\n*/.apply/\n*/.server.lock\n*/.*.lock.*\n*/.local.json\n*/.discuss/\n*/files/\n*/.trash/\n');
      const send = async (method: string, path: string, body?: unknown) => {
        const r = await fetch(at(url!, path), { method, headers: { 'content-type': 'application/json', origin: originOf(url!) }, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await r.text();
        return { status: r.status, body: text ? (JSON.parse(text) as any) : null };
      };
      const events: { event: string; data: any }[] = [];
      const ac = new AbortController();
      const res = await fetch(`${url}api/events`, { signal: ac.signal });
      (async () => {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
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
              if (event) events.push({ event, data: data ? JSON.parse(data) : null });
            }
          }
        } catch {
          // aborted
        }
      })();
      /** The next `event` after the first `skip` of its kind. */
      const until = async (event: string, skip = 0) => {
        const t1 = performance.now();
        const found = () => events.filter(e => e.event === event)[skip];
        while (!found() && performance.now() - t1 < 15_000) await Bun.sleep(20);
        if (!found()) throw new Error(`no ${event} #${skip + 1}; got ${JSON.stringify(events.filter(e => e.event !== "doc"))}`);
        return found()!;
      };

      const doc = await send('GET', '/api/doc');
      expect(doc.body.doc.comments.map((c: any) => c.id)).toEqual(['c1', 'c2']);

      // 3. comment
      const c = await send('POST', '/api/comments', { target: 'sequence:booking#m1', text: '送出前要先確認還有名額' });
      expect(c.status).toBe(201);
      expect(md()).toContain('target="sequence:booking#m1"');

      // 4. apply: the new comment alone; the two "to confirm" wait, until the person writes what they decide
      useFake('replace', {
        FAKE_EDITS: JSON.stringify([
          ['user->>api: POST /bookings', 'user->>api: POST /bookings (seats checked)'],
          ['  email varchar\n}', '  email varchar\n  canceled_at timestamp\n}'],
          ["          description: 預約成功\n", "          description: 預約成功\n        '409':\n          description: 名額已滿\n"],
        ]),
      });
      expect((await send('PATCH', '/api/comments/c1', { text: '待確認：取消的預約要留紀錄' })).status).toBe(200);
      expect(md()).toContain('status=open -->取消的預約要留紀錄');
      const a = await send('POST', '/api/apply', {});
      expect(a.status).toBe(202);
      const applied = await until('apply:done');
      expect(applied.data.ok).toBe(true);
      expect(applied.data.resolved.sort()).toEqual(['c1', 'c3']);
      expect(applied.data.diff['sequence:booking#m1']).toBe('mod');
      expect(applied.data.diff['erd:core#bookings.canceled_at']).toBe('new');
      expect(md()).toContain('(seats checked)');
      expect(md().match(/status=open/g)).toHaveLength(1);
      expect(md()).toContain('status=open -->待確認：名額滿了回哪個狀態碼？');
      expect(md().match(/status=applied/g)).toHaveLength(2);

      // 5. chat: a question answered without a version, then an edit that makes one
      useFake('chat-answer');
      const before = (await send('GET', '/api/doc')).body.version;
      expect((await send('POST', '/api/chat', { text: `${ASK} 這支 API 牽動哪些地方？`, target: 'openapi:api#postBookings', view: 'api' })).status).toBe(202);
      const answer = await until('chat:done');
      expect(answer.data.version ?? null).toBe(null);
      expect(answer.data.line.version ?? null).toBe(null);
      expect((await send('GET', '/api/doc')).body.version).toBe(before);

      useFake('replace', { FAKE_EDITS: JSON.stringify([['api-->>user: 201 Created', 'api-->>user: 201 Created, or 409 when full']]), FAKE_SAY: SAY });
      expect((await send('POST', '/api/chat', { text: `${EDIT} 名額滿了回 409`, target: 'sequence:booking#m2', view: 'sequence' })).status).toBe(202);
      const edit = await until('chat:done', 1);
      expect(edit.data.line.version).toBe(before + 1);
      expect(edit.data.diff['sequence:booking#m2']).toBe('mod');
      expect(md()).toContain('409 when full');
      ac.abort();

      // the conversation is on disk, beside the design
      const chatDir = design('coffee', '.chat');
      const logs = readdirSync(chatDir).map(f => readFileSync(join(chatDir, f), 'utf8')).join('\n');
      expect(logs).toContain(ASK);
      expect(logs).toContain(EDIT);
      expect(logs).toContain(SAY);
    } finally {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);

    // 6. export
    const exp = spawnSync(process.execPath, [bin, 'export', 'coffee', '--here'], { cwd: root, env, encoding: 'utf8' });
    expect(exp.status).toBe(0);
    const files = ['handoff.md', 'design.md', 'openapi.yaml', 'schema.dbml', 'changes.md'];
    for (const f of files) {
      expect(exp.stdout).toContain(`design/coffee/export/${f}`);
      expect(existsSync(design('coffee', 'export', f))).toBe(true);
    }
    const handoff = readFileSync(design('coffee', 'export', 'handoff.md'), 'utf8');
    expect(handoff).toContain('POST /bookings (seats checked)');
    expect(handoff).toContain('409 when full');
    expect(handoff).toContain('canceled_at');
    for (const f of files) {
      const text = readFileSync(design('coffee', 'export', f), 'utf8');
      for (const s of [ASK, EDIT, SAY, '牽動']) expect(text).not.toContain(s);
    }

    // 7. git: changes only under design/, including design/.gitignore; the chat logs and the lock are ignored
    const status = git('status', '--porcelain', '--untracked-files=all').stdout.split('\n').filter(Boolean).map(l => l.slice(3));
    expect(status.length).toBeGreaterThan(0);
    expect(status.filter(p => !p.startsWith('design/'))).toEqual([]);
    expect(status).toContain('design/.gitignore');
    expect(status).toContain('design/coffee/design.md');
    expect(status).toContain('design/coffee/source/prd.md');
    expect(status).toContain('design/coffee/export/handoff.md');
    expect(status.filter(p => /\/\.chat\/|\.round\.lock|\.server\.lock|\/\.apply\//.test(p))).toEqual([]);
    expect(existsSync(design('coffee', '.apply'))).toBe(false);
  }, 60_000);

  test('#4 one Specfit per design: a second `specfit x` points at the running one, and `specfit import --name x` refuses', async () => {
    mkdirSync(design('solo'), { recursive: true });
    writeFileSync(design('solo', 'design.md'), '# solo\n');
    const child = spawn(process.execPath, [bin, 'solo', '--here', '--no-open', '--port', '0'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', d => (out += d));
    child.stderr!.on('data', d => (out += d));
    const exited = new Promise<number | null>(res => child.on('exit', code => res(code)));
    try {
      const t0 = performance.now();
      while (!/http:\/\/127\.0\.0\.1:\d+\/d\/\w+\//.test(out) && performance.now() - t0 < 8000) await Bun.sleep(20);
      const url = /http:\/\/127\.0\.0\.1:\d+\/d\/\w+\//.exec(out)?.[0];
      expect(url).toBeDefined();
      expect(JSON.parse(readFileSync(design('solo', '.server.lock'), 'utf8'))).toMatchObject({ pid: child.pid, url });
      const second = spawnSync(process.execPath, [bin, 'solo', '--here', '--no-open', '--port', '0'], { cwd: root, env, encoding: 'utf8', timeout: 10_000 });
      expect(second.status).toBe(0);
      expect(second.stdout).toContain(`solo is already open at ${url} (pid ${child.pid})`);
      const imp = spawnSync(process.execPath, [bin, 'import', prd, '--name', 'solo', '--force', '--here'], { cwd: root, env, encoding: 'utf8', timeout: 10_000 });
      expect(imp.status).toBe(1);
      expect(imp.stderr).toContain(`Specfit has ${tildePath(realpathSync(root))}/design/solo open at ${url} (pid ${child.pid}); import on its page, or stop it first`);
      expect(readFileSync(design('solo', 'design.md'), 'utf8')).toBe('# solo\n');
      expect(existsSync(design('solo', 'source'))).toBe(false);
    } finally {
      child.kill('SIGINT');
      await exited;
    }
    expect(existsSync(design('solo', '.server.lock'))).toBe(false);
    expect(readdirSync(design('solo')).filter(f => f.includes('.lock'))).toEqual([]);
  }, 30_000);

  test('Ctrl-C twice during a slow round: exit 1 at once, the agent and its child gone, no lock and no .apply/ left', async () => {
    mkdirSync(design('sig'), { recursive: true });
    cpSync(join(import.meta.dir, '../fixtures/coffee/design.md'), design('sig', 'design.md'));
    const pids = join(root, 'sig-pids');
    writeFileSync(design('sig', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=stubborn', `FAKE_PIDS=${pids}`, process.execPath, fake], loginHint: 'fake login' } }));
    const child = spawn(process.execPath, [bin, 'sig', '--here', '--no-open', '--port', '0'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', d => (out += d));
    child.stderr!.on('data', d => (out += d));
    const exited = new Promise<number | null>(res => child.on('exit', (code, sig) => res(code ?? (sig ? -1 : null))));
    const t0 = performance.now();
    while (!/http:\/\/127\.0\.0\.1:\d+\/d\/\w+\//.test(out) && performance.now() - t0 < 8000) await Bun.sleep(20);
    const url = /http:\/\/127\.0\.0\.1:\d+\/d\/\w+\//.exec(out)![0];
    const h = { 'content-type': 'application/json', origin: originOf(url) };
    expect((await fetch(`${url}api/comments`, { method: 'POST', headers: h, body: JSON.stringify({ target: 'sequence:booking#m4', text: '改一下' }) })).status).toBe(201);
    expect((await fetch(`${url}api/apply`, { method: 'POST', headers: h })).status).toBe(202);
    while (!existsSync(pids) && performance.now() - t0 < 8000) await Bun.sleep(20);
    const [agent, grandchild] = readFileSync(pids, 'utf8').split(' ').map(Number);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(alive(agent!)).toBe(true);
    // The first signal stops the round through the server: the agent ignores SIGTERM, so that takes a second.
    child.kill('SIGTERM');
    await Bun.sleep(200);
    expect(child.exitCode).toBe(null);
    child.kill('SIGTERM');
    expect(await exited).toBe(1);
    for (let i = 0; i < 40 && (alive(agent!) || alive(grandchild!)); i++) await Bun.sleep(25);
    expect([alive(agent!), alive(grandchild!)]).toEqual([false, false]);
    expect(readdirSync(design('sig')).filter(f => f.includes('.lock') || f === '.apply')).toEqual([]);
    expect(readFileSync(design('sig', 'design.md'), 'utf8')).not.toContain('(seats checked)');
  }, 30_000);
});
