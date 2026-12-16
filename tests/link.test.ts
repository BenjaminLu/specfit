// A design linked to a repo, read only (src/link.ts): the file, what import reads from the
// linked repo, the commands and the home page's Import field.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig } from '../src/agent.ts';
import { ignoreChatLogs } from '../src/chat.ts';
import { EXPORT_KINDS, writeExports } from '../src/export/index.ts';
import { importDocument, repoContext } from '../src/importer.ts';
import { LOCAL_FILE, readLink, readLinkDetailed, writeLink } from '../src/link.ts';
import { startServer } from '../src/server.ts';
import { DesignStore } from '../src/store.ts';

const bin = join(import.meta.dir, '../bin/specfit.ts');
const fake = join(import.meta.dir, 'fake-agent.ts');
const prdMd = join(import.meta.dir, '../fixtures/import/prd.md');
const cfg = (): AgentConfig => ({ agent: { command: [process.execPath, fake], loginHint: 'fake login' }, lang: 'zh-TW' });

let root: string;
let home: string;
let repo: string;
const git = (cwd: string, ...a: string[]) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });
const commit = (cwd: string) => {
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'x');
};
/** A git repo at `dir` with a schema and a route. */
function makeRepo(dir: string) {
  mkdirSync(join(dir, 'db'), { recursive: true });
  mkdirSync(join(dir, 'src', 'routes'), { recursive: true });
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'db', 'schema.sql'), 'create table bookings (id int primary key);\n');
  writeFileSync(join(dir, 'src', 'routes', 'bookings.ts'), "app.post('/bookings', create);\n");
  commit(dir);
}
const design = (name: string) => {
  const d = join(home, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'design.md'), `# ${name}\n`);
  return d;
};
const cli = (args: string[], cwd = root, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...process.env, HOME: join(root, 'me'), SPECFIT_HOME: home, ...env }, encoding: 'utf8', timeout: 30_000 });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-link-')));
  home = join(root, 'home');
  repo = join(root, 'repo');
  mkdirSync(join(root, 'me'));
  makeRepo(repo);
});
afterEach(() => {
  for (const k of ['FAKE_AGENT', 'FAKE_RECORD']) delete process.env[k];
  rmSync(root, { recursive: true, force: true });
});

describe('.local.json', () => {
  test('write, read, remove; unknown keys stay; the file is written whole', () => {
    const d = design('coffee');
    expect(readLink(d)).toBeNull();
    writeFileSync(join(d, LOCAL_FILE), JSON.stringify({ note: 'mine', n: 1 }));
    writeLink(d, repo);
    expect(readLink(d)).toBe(repo);
    expect(JSON.parse(readFileSync(join(d, LOCAL_FILE), 'utf8'))).toEqual({ repo, note: 'mine', n: 1 });
    expect(readdirSync(d).filter(f => f.endsWith('.tmp'))).toEqual([]);
    writeLink(d, null);
    expect(readLink(d)).toBeNull();
    expect(JSON.parse(readFileSync(join(d, LOCAL_FILE), 'utf8'))).toEqual({ note: 'mine', n: 1 });
  });

  test('removing the last key removes the file', () => {
    const d = design('coffee');
    writeLink(d, repo);
    writeLink(d, null);
    expect(existsSync(join(d, LOCAL_FILE))).toBe(false);
    writeLink(d, null); // nothing to remove: not an error
  });

  test('a broken file is no link, and says why', () => {
    const d = design('coffee');
    for (const text of ['{nope', '[]', '{"repo":7}', '{"repo":"relative/path"}']) {
      writeFileSync(join(d, LOCAL_FILE), text);
      const r = readLinkDetailed(d);
      expect(r.repo).toBeNull();
      expect(r.problem).toBeTruthy();
    }
    writeLink(d, repo); // replaces it
    expect(readLink(d)).toBe(repo);
  });

  test('git ignores it where Specfit writes its .gitignore', () => {
    git(root, 'init', '-q');
    mkdirSync(home);
    ignoreChatLogs(home);
    expect(readFileSync(join(home, '.gitignore'), 'utf8')).toContain('*/.local.json\n');
    const d = design('coffee');
    writeLink(d, repo);
    expect(git(root, 'check-ignore', '-q', join(d, LOCAL_FILE)).status).toBe(0);
  });
});

describe('repoContext', () => {
  test('null is empty; a git repo gives its schema and routes', () => {
    expect(repoContext(null).size).toBe(0);
    expect([...repoContext(repo).keys()].sort()).toEqual(['repo/db/schema.sql', 'repo/src/routes/bookings.ts']);
    expect(repoContext(join(root, 'nowhere')).size).toBe(0);
    mkdirSync(join(root, 'plain'));
    expect(repoContext(join(root, 'plain')).size).toBe(0);
  });

  test('a subfolder of a work tree reads what is tracked under it', () => {
    expect([...repoContext(join(repo, 'src')).keys()]).toEqual(['repo/routes/bookings.ts']);
  });

  test('a link out of the repo is not followed', () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'schema.sql'), 'OUTSIDE\n');
    rmSync(join(repo, 'db'), { recursive: true });
    symlinkSync(outside, join(repo, 'db'));
    expect([...repoContext(repo).keys()]).toEqual(['repo/src/routes/bookings.ts']);
  });

  test('the designs folder is left out when the repo holds it', () => {
    mkdirSync(join(repo, 'design', 'x', 'db'), { recursive: true });
    writeFileSync(join(repo, 'design', 'x', 'db', 'schema.sql'), 'other design\n');
    commit(repo);
    expect([...repoContext(repo).keys()]).toContain('repo/design/x/db/schema.sql');
    expect([...repoContext(repo, join(repo, 'design')).keys()].some(k => k.includes('design/'))).toBe(false);
  });
});

describe('import with a link', () => {
  const run = (name: string, lines: string[], h = home) => importDocument(prdMd, { home: h, name, config: cfg(), timeoutMs: 10_000, onLine: l => lines.push(l) });

  test('reads the linked repo, though the designs folder is in no repo', async () => {
    const d = design('coffee');
    writeLink(d, repo);
    const rec = join(root, 'prompt.txt');
    process.env.FAKE_AGENT = 'import-from';
    process.env.FAKE_RECORD = rec;
    const r = await run('coffee', [], home);
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    const prompt = readFileSync(rec, 'utf8');
    expect(prompt).toContain('repo/db/schema.sql');
    expect(prompt).toContain('repo/src/routes/bookings.ts');
    expect(git(repo, 'status', '--porcelain').stdout).toBe(''); // nothing written in the repo
  });

  test('with no link, the repo around the designs folder is used as before, and its design/ is left out', async () => {
    const h = join(repo, 'design');
    mkdirSync(join(h, 'other', 'db'), { recursive: true });
    writeFileSync(join(h, 'other', 'db', 'schema.sql'), 'another design\n');
    commit(repo);
    const rec = join(root, 'prompt.txt');
    process.env.FAKE_AGENT = 'import-from';
    process.env.FAKE_RECORD = rec;
    const r = await run('coffee', [], h);
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    const prompt = readFileSync(rec, 'utf8');
    expect(prompt).toContain('repo/db/schema.sql');
    expect(prompt).not.toContain('another design');
    expect(prompt).not.toContain('repo/design/');
  });

  test('a link to a folder that is gone: the import finishes and says so, and reads no other repo', async () => {
    const d = design('coffee');
    const gone = join(root, 'gone');
    writeLink(d, gone);
    process.env.FAKE_AGENT = 'import';
    const lines: string[] = [];
    const seen: string[][] = [];
    const r = await importDocument(prdMd, { home, name: 'coffee', config: cfg(), timeoutMs: 10_000, onLine: l => lines.push(l), onRepo: f => seen.push(f) });
    expect(r.ok).toBe(true);
    expect(lines).toContain(`The linked repo is not there any more: ${gone}`);
    expect(seen).toEqual([[]]);
  });

  test('a broken .local.json is no link: a progress line, not a crash', async () => {
    const d = design('coffee');
    writeFileSync(join(d, LOCAL_FILE), '{nope');
    process.env.FAKE_AGENT = 'import';
    const lines: string[] = [];
    const r = await run('coffee', lines);
    expect(r.ok).toBe(true);
    expect(lines.some(l => l.includes('.local.json') && l.includes('no repo is linked'))).toBe(true);
  });

  test('no export contains the linked path, and none contains the file', () => {
    const d = design('coffee');
    writeLink(d, repo);
    const paths = writeExports(new DesignStore(d), [...EXPORT_KINDS], { delta: true, comments: true });
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      const text = readFileSync(p, 'utf8');
      expect(text).not.toContain(repo);
      expect(text).not.toContain(LOCAL_FILE);
    }
    expect(readdirSync(join(d, 'export')).some(f => f.includes('local'))).toBe(false);
  });
});

describe('specfit link', () => {
  test('sets, prints, removes; a relative path and ~ are resolved by the command', () => {
    const d = design('coffee');
    expect(cli(['link', 'coffee']).stdout).toContain('not linked');
    let r = cli(['link', 'coffee', 'repo']);
    expect(r.status).toBe(0);
    expect(readLink(d)).toBe(repo);
    expect(cli(['link', 'coffee']).stdout.trim()).toBe(repo);
    r = cli(['link', 'coffee', '--remove']);
    expect(r.status).toBe(0);
    expect(readLink(d)).toBeNull();
    // ~ is the account's home folder: here HOME is root/me, and the repo is made to sit in it.
    makeRepo(join(root, 'me', 'app'));
    expect(cli(['link', 'coffee', '~/app']).status).toBe(0);
    expect(readLink(d)).toBe(join(root, 'me', 'app'));
    // A subfolder of a work tree is taken as given.
    expect(cli(['link', 'coffee', join(repo, 'src')]).status).toBe(0);
    expect(readLink(d)).toBe(join(repo, 'src'));
  });

  test('an unknown design, a folder that is not a git work tree and a missing one: an error and 1', () => {
    const d = design('coffee');
    let r = cli(['link', 'nope', repo]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no design called nope');
    mkdirSync(join(root, 'plain'));
    for (const p of [join(root, 'plain'), join(root, 'missing')]) {
      r = cli(['link', 'coffee', p]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('not a git work tree');
    }
    expect(readLink(d)).toBeNull();
    expect(cli(['link']).status).toBe(1);
    expect(cli(['link', 'coffee', repo, '--remove']).status).toBe(1);
  });

  test('it never starts the server, and writes nothing in the repo', () => {
    design('coffee');
    const r = cli(['link', 'coffee', repo]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('http://');
    expect(git(repo, 'status', '--porcelain').stdout).toBe('');
  });

  test('it follows the migration step: a design still in design/<name> is found', () => {
    mkdirSync(join(home, 'design', 'old'), { recursive: true });
    writeFileSync(join(home, 'design', 'old', 'design.md'), '# old\n');
    expect(cli(['link', 'old', repo]).status).toBe(0);
    expect(readLink(join(home, 'old'))).toBe(repo);
  });

  test('import --repo links first; a bad path stops before anything is made', () => {
    const bad = cli(['import', prdMd, '--name', 'coffee', '--repo', join(root, 'plain')]);
    expect(bad.status).toBe(1);
    expect(existsSync(join(home, 'coffee'))).toBe(false);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import', process.execPath, fake], loginHint: 'fake login' } }));
    const ok = cli(['import', prdMd, '--name', 'coffee', '--repo', 'repo']);
    expect(ok.status).toBe(0);
    expect(readLink(join(home, 'coffee'))).toBe(repo);
    expect(ok.stdout).toContain('Linked coffee');
  });
});

describe('the home page Import', () => {
  let server: { url: string; stop(): Promise<void> } | undefined;
  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });
  const upload = (fields: Record<string, string>) => {
    const form = new FormData();
    form.set('file', new File(['# Spec\n\nA paragraph.\n'], 'spec.md'));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    const origin = new URL(server!.url).origin;
    return fetch(`${origin}/api/designs/import`, { method: 'POST', headers: { origin }, body: form });
  };
  const start = () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import', process.execPath, fake], loginHint: 'fake login' } }));
    server = startServer({ home, port: 0 });
  };

  test('a relative path and a folder that is not a git work tree are 400, and leave no design behind', async () => {
    start();
    mkdirSync(join(root, 'plain'));
    for (const [repoField, why] of [['repo', 'absolute'], ['~/repo', 'absolute'], [join(root, 'plain'), 'git work tree'], [join(root, 'missing'), 'git work tree']] as const) {
      const r = await upload({ name: 'prd', repo: repoField });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toContain(why);
      expect(existsSync(join(home, 'prd'))).toBe(false);
    }
  });

  test('an absolute path to a work tree links the new design', async () => {
    start();
    const r = await upload({ name: 'prd', repo });
    expect(r.status).toBe(202);
    expect(readLink(join(home, 'prd'))).toBe(repo);
  });

  test('without the field, no link', async () => {
    start();
    const r = await upload({ name: 'prd' });
    expect(r.status).toBe(202);
    expect(existsSync(join(home, 'prd', LOCAL_FILE))).toBe(false);
  });
});
