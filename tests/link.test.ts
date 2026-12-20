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
import { addLink, LOCAL_FILE, readLinks, readLinksDetailed, removeLinks, resolveLink } from '../src/link.ts';
import { linkedFiles } from '../src/repo-read.ts';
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
  git(dir, 'init', '-q', '-b', 'main');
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


/** repo on main has `bookings`; feat/booking has `orders` as well; `other` is checked out. */
function twoBranches() {
  git(repo, 'checkout', '-q', '-b', 'feat/booking');
  writeFileSync(join(repo, 'db', 'schema.sql'), 'create table orders (id int);\n');
  writeFileSync(join(repo, 'db', 'extra.sql'), '-- only on the feature\n');
  commit(repo);
  git(repo, 'checkout', '-q', '-b', 'other', 'main');
  writeFileSync(join(repo, 'db', 'schema.sql'), 'create table other_only (id int);\n');
}
const text = (m: Map<string, Uint8Array>, k: string) => new TextDecoder().decode(m.get(k));

describe('.local.json', () => {
  test('add, list, remove; the same link again changes nothing; unknown keys stay', () => {
    const d = design('coffee');
    writeFileSync(join(d, LOCAL_FILE), JSON.stringify({ note: 'mine' }));
    expect(addLink(d, { repo, branch: 'main' })).toBe(true);
    expect(addLink(d, { repo, branch: 'main' })).toBe(false);
    expect(addLink(d, { repo, branch: 'feat/booking' })).toBe(true);
    expect(readLinks(d)).toEqual([{ repo, branch: 'main' }, { repo, branch: 'feat/booking' }]);
    expect(JSON.parse(readFileSync(join(d, LOCAL_FILE), 'utf8'))).toEqual({ links: readLinks(d), note: 'mine' });
    expect(readdirSync(d).filter(f => f.endsWith('.tmp'))).toEqual([]);
    expect(removeLinks(d, repo, 'main')).toBe(1);
    expect(removeLinks(d, repo)).toBe(1); // every branch left
    expect(removeLinks(d, repo)).toBe(0);
    expect(JSON.parse(readFileSync(join(d, LOCAL_FILE), 'utf8'))).toEqual({ note: 'mine' });
  });

  test('removing the last link of a file with nothing else removes the file', () => {
    const d = design('coffee');
    addLink(d, { repo, branch: 'main' });
    removeLinks(d, repo);
    expect(existsSync(join(d, LOCAL_FILE))).toBe(false);
  });

  test('a broken file is no link, and says why; the old { repo } shape is not read', () => {
    const d = design('coffee');
    for (const t of ['{nope', '[]', '{"links":7}', `{"repo":${JSON.stringify(repo)}}`.replace('{"repo"', '{"links":[{"repo"').replace('}', ',"branch":""}]}')]) {
      writeFileSync(join(d, LOCAL_FILE), t);
      const r = readLinksDetailed(d);
      expect(r.links).toEqual([]);
      expect(r.problem).toBeTruthy();
    }
    writeFileSync(join(d, LOCAL_FILE), JSON.stringify({ repo }));
    expect(readLinksDetailed(d)).toEqual({ links: [] });
  });

  test('resolveLink: the checked-out branch by default; a detached HEAD, an unknown branch, a relative path, a plain folder are refused', () => {
    expect(resolveLink(repo)).toEqual({ repo, branch: 'main' });
    twoBranches();
    expect(resolveLink(repo)).toEqual({ repo, branch: 'other' });
    expect(resolveLink(repo, 'feat/booking').branch).toBe('feat/booking');
    expect(() => resolveLink(repo, 'nope')).toThrow(/no branch nope/);
    expect(() => resolveLink('repo')).toThrow(/absolute/);
    mkdirSync(join(root, 'plain'));
    expect(() => resolveLink(join(root, 'plain'))).toThrow(/not a git work tree/);
    git(repo, 'checkout', '-q', '--detach');
    expect(() => resolveLink(repo)).toThrow(/detached HEAD/);
    expect(resolveLink(repo, 'main').branch).toBe('main');
  });

  test('git ignores it where Specfit writes its .gitignore', () => {
    git(root, 'init', '-q');
    mkdirSync(home);
    ignoreChatLogs(home);
    expect(readFileSync(join(home, '.gitignore'), 'utf8')).toContain('*/.local.json\n');
    const d = design('coffee');
    addLink(d, { repo, branch: 'main' });
    expect(git(root, 'check-ignore', '-q', join(d, LOCAL_FILE)).status).toBe(0);
    // N5: what a round moves to the design's trash stays out of git too.
    mkdirSync(join(d, '.trash', 'round-1'), { recursive: true });
    writeFileSync(join(d, '.trash', 'round-1', 'stray.txt'), 'x');
    expect(git(root, 'check-ignore', '-q', join(d, '.trash', 'round-1', 'stray.txt')).status).toBe(0);
  });
});

describe('linkedFiles', () => {
  test('two branches of one repo read as they are committed, while a third is checked out, and the work tree is untouched', () => {
    twoBranches();
    const d = design('coffee');
    addLink(d, { repo, branch: 'main' });
    addLink(d, { repo, branch: 'feat/booking' });
    const before = git(repo, 'status', '--porcelain').stdout;
    const { files, notes } = linkedFiles(d);
    expect(notes).toEqual([]);
    expect([...files.keys()].sort()).toEqual([
      'repo@feat%2Fbooking/db/extra.sql',
      'repo@feat%2Fbooking/db/schema.sql',
      'repo@feat%2Fbooking/src/routes/bookings.ts',
      'repo@main/db/schema.sql',
      'repo@main/src/routes/bookings.ts',
    ]);
    expect(text(files, 'repo@main/db/schema.sql')).toContain('bookings');
    expect(text(files, 'repo@feat%2Fbooking/db/schema.sql')).toContain('orders');
    expect(readFileSync(join(repo, 'db', 'schema.sql'), 'utf8')).toContain('other_only'); // still what is checked out
    expect(git(repo, 'status', '--porcelain').stdout).toBe(before);
  });

  test('two repos with one folder name get a number; a missing repo and a missing branch are one line each and the rest is read', () => {
    const d = design('coffee');
    const other = join(root, 'elsewhere', 'repo');
    makeRepo(other);
    addLink(d, { repo, branch: 'main' });
    addLink(d, { repo: other, branch: 'main' });
    addLink(d, { repo: join(root, 'gone'), branch: 'main' });
    addLink(d, { repo, branch: 'ghost' });
    const { files, notes } = linkedFiles(d);
    expect([...files.keys()].some(k => k.startsWith('repo@main/'))).toBe(true);
    expect([...files.keys()].some(k => k.startsWith('repo-2@main/'))).toBe(true);
    expect(notes).toEqual([`The linked repo is not there any more: ${join(root, 'gone')}`, 'The branch is not there any more: repo on ghost']);
  });

  test('a subfolder limits reading to it; a tree symlink and a submodule are skipped', () => {
    mkdirSync(join(repo, 'db', 'migrations'));
    writeFileSync(join(repo, 'db', 'migrations', '001.sql'), '-- m\n');
    symlinkSync('schema.sql', join(repo, 'db', 'alias.sql'));
    commit(repo);
    const d = design('coffee');
    addLink(d, resolveLink(join(repo, 'db'), 'main'));
    expect([...linkedFiles(d).files.keys()].sort()).toEqual(['db@main/migrations/001.sql', 'db@main/schema.sql']);
  });

  test('a linked subfolder is read from its branch while a branch without it is checked out', () => {
    git(repo, 'checkout', '-q', '-b', 'feat');
    mkdirSync(join(repo, 'apps', 'booking'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'booking', 'schema.sql'), '-- booking\n');
    commit(repo);
    const d = design('coffee');
    const sub = join(repo, 'apps', 'booking');
    addLink(d, resolveLink(sub));
    expect(readLinks(d)).toEqual([{ repo, path: 'apps/booking', branch: 'feat' }]);
    git(repo, 'checkout', '-q', 'main');
    expect(existsSync(sub)).toBe(false);
    const { files, notes } = linkedFiles(d);
    expect(notes).toEqual([]);
    expect([...files.keys()]).toEqual(['booking@feat/schema.sql']);
    expect(cli(['link', 'coffee']).stdout).toContain(`${sub}  feat`);
    expect(removeLinks(d, sub)).toBe(1);
  });

  test('the total is shared evenly over the links, and the rules still apply', () => {
    for (let i = 0; i < 10; i++) writeFileSync(join(repo, 'db', `t${i}.sql`), `-- ${i}\n`);
    writeFileSync(join(repo, 'db', 'seed.sql'), '-- no\n');
    commit(repo);
    const other = join(root, 'o', 'second');
    makeRepo(other);
    const d = design('coffee');
    addLink(d, { repo, branch: 'main' });
    addLink(d, { repo: other, branch: 'main' });
    const { files } = linkedFiles(d, { files: 6, bytes: 400 * 1024 });
    const mine = [...files.keys()].filter(k => k.startsWith('repo@main/'));
    expect(mine).toHaveLength(3);
    expect([...files.keys()].filter(k => k.startsWith('second@main/'))).toHaveLength(2);
    expect([...linkedFiles(d).files.keys()].some(k => k.includes('seed'))).toBe(false);
  });

  test('branch names that differ only by a slash or by case give distinct safe folders', () => {
    git(repo, 'branch', 'feat-booking');
    git(repo, 'branch', 'feat/booking');
    git(repo, 'branch', 'Feat-Booking');
    const d = design('coffee');
    for (const b of ['feat-booking', 'feat/booking', 'Feat-Booking']) addLink(d, { repo, branch: b });
    const tops = new Set([...linkedFiles(d).files.keys()].map(k => k.split('/')[0]!.toLowerCase()));
    expect(tops.size).toBe(3);
    for (const t of tops) expect(t).not.toContain('/');
  });
});

describe('import with links', () => {
  const run = (lines: string[], h = home, name = 'coffee') => importDocument(prdMd, { home: h, name, config: cfg(), timeoutMs: 10_000, onLine: l => lines.push(l) });

  test('the agent gets each linked branch under repo/, whatever is checked out; the repo stays as it was', async () => {
    twoBranches();
    const d = design('coffee');
    addLink(d, { repo, branch: 'main' });
    addLink(d, { repo, branch: 'feat/booking' });
    const rec = join(root, 'prompt.txt');
    process.env.FAKE_AGENT = 'import';
    process.env.FAKE_RECORD = rec;
    const before = git(repo, 'status', '--porcelain').stdout;
    const r = await run([]);
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    const p = readFileSync(rec, 'utf8');
    expect(p).toContain('repo/repo@main/db/schema.sql');
    expect(p).toContain('repo/repo@feat%2Fbooking/db/extra.sql');
    expect(p).toContain('the repositories this design describes');
    expect(git(repo, 'status', '--porcelain').stdout).toBe(before);
  });

  test('a missing repo is one line naming its path, and the import finishes', async () => {
    const d = design('coffee');
    const gone = join(root, 'gone');
    addLink(d, { repo: gone, branch: 'main' });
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
    const r = await run(lines);
    expect(r.ok).toBe(true);
    expect(lines.some(l => l.includes('.local.json') && l.includes('cannot be read'))).toBe(true);
  });

  test('with no link, the repo around the designs folder is read as before, and its design/ is left out', async () => {
    const h = join(repo, 'design');
    mkdirSync(join(h, 'other', 'db'), { recursive: true });
    writeFileSync(join(h, 'other', 'db', 'schema.sql'), 'another design\n');
    commit(repo);
    const rec = join(root, 'prompt.txt');
    process.env.FAKE_AGENT = 'import';
    process.env.FAKE_RECORD = rec;
    const r = await run([], h);
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    const p = readFileSync(rec, 'utf8');
    expect(p).toContain('repo/db/schema.sql');
    expect(p).not.toContain('another design');
  });

  test('no export contains a linked path or the file', () => {
    const d = design('coffee');
    addLink(d, { repo, branch: 'main' });
    const paths = writeExports(new DesignStore(d), [...EXPORT_KINDS], { delta: true, comments: true });
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      const t = readFileSync(p, 'utf8');
      expect(t).not.toContain(repo);
      expect(t).not.toContain(LOCAL_FILE);
    }
  });
});

describe('specfit link', () => {
  test('add, list, remove', () => {
    twoBranches();
    const d = design('coffee');
    expect(cli(['link', 'coffee']).stdout).toContain('not linked');
    expect(cli(['link', 'coffee', 'repo']).status).toBe(0); // relative: the branch checked out, other
    expect(readLinks(d)).toEqual([{ repo, branch: 'other' }]);
    expect(cli(['link', 'coffee', 'repo', '--branch', 'main']).status).toBe(0);
    const again = cli(['link', 'coffee', 'repo', '--branch', 'main']);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('already linked');
    expect(readLinks(d)).toHaveLength(2);
    expect(cli(['link', 'coffee']).stdout).toContain(`${repo}  main`);
    expect(cli(['link', 'coffee', '--remove', 'repo', '--branch', 'other']).status).toBe(0);
    expect(readLinks(d)).toEqual([{ repo, branch: 'main' }]);
    expect(cli(['link', 'coffee', '--remove', 'repo']).stdout).toContain('Removed 1');
    expect(readLinks(d)).toEqual([]);
  });

  test('errors exit 1: unknown design, not a work tree, unknown branch, detached HEAD, a round running', () => {
    const d = design('coffee');
    mkdirSync(join(root, 'plain'));
    expect(cli(['link', 'nope', repo]).stderr).toContain('no design called nope');
    expect(cli(['link', 'coffee', join(root, 'plain')]).stderr).toContain('not a git work tree');
    expect(cli(['link', 'coffee', repo, '--branch', 'ghost']).status).toBe(1);
    git(repo, 'checkout', '-q', '--detach');
    const det = cli(['link', 'coffee', repo]);
    expect(det.status).toBe(1);
    expect(det.stderr).toContain('detached HEAD');
    writeFileSync(join(d, '.round.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const busy = cli(['link', 'coffee', repo, '--branch', 'main']);
    expect(busy.status).toBe(1);
    expect(busy.stderr).toContain('a round is running');
    expect(cli(['link', 'coffee']).status).toBe(0); // listing needs no check
    expect(readLinks(d)).toEqual([]);
  });

  test('it never starts the server, writes nothing in the repo, and with --here keeps .local.json out of git', () => {
    git(root, 'init', '-q');
    const d = join(root, 'design', 'coffee');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'design.md'), '# coffee\n');
    const r = cli(['link', 'coffee', repo, '--here'], root);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('http://');
    expect(git(repo, 'status', '--porcelain').stdout).toBe('');
    expect(git(root, 'check-ignore', '-q', join(d, LOCAL_FILE)).status).toBe(0);
  });

  test('a design still in design/<name> is found after the migration step', () => {
    mkdirSync(join(home, 'design', 'old'), { recursive: true });
    writeFileSync(join(home, 'design', 'old', 'design.md'), '# old\n');
    expect(cli(['link', 'old', repo]).status).toBe(0);
    expect(readLinks(join(home, 'old'))).toEqual([{ repo, branch: 'main' }]);
  });

  test('import --repo --branch links first; a bad path or branch stops before anything is made', () => {
    expect(cli(['import', prdMd, '--name', 'coffee', '--repo', join(root, 'plain')]).status).toBe(1);
    expect(cli(['import', prdMd, '--name', 'coffee', '--repo', repo, '--branch', 'ghost']).status).toBe(1);
    expect(cli(['import', prdMd, '--name', 'coffee', '--branch', 'main']).status).toBe(1);
    expect(existsSync(join(home, 'coffee'))).toBe(false);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import', process.execPath, fake], loginHint: 'fake login' } }));
    const ok = cli(['import', prdMd, '--name', 'coffee', '--repo', 'repo', '--branch', 'main']);
    expect(ok.status).toBe(0);
    expect(readLinks(join(home, 'coffee'))).toEqual([{ repo, branch: 'main' }]);
  });

  test('import --repo with --here leaves .local.json ignored', () => {
    git(root, 'init', '-q');
    writeFileSync(join(root, 'specfit.json'), '{}');
    mkdirSync(join(root, 'design'), { recursive: true });
    writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import', process.execPath, fake], loginHint: 'fake login' } }));
    const ok = cli(['import', prdMd, '--name', 'coffee', '--repo', repo, '--here'], root);
    expect(ok.status).toBe(0);
    expect(git(root, 'check-ignore', '-q', join(root, 'design', 'coffee', LOCAL_FILE)).status).toBe(0);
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

  test('a relative path, a folder that is not a work tree and an unknown branch are 400 and leave no design behind', async () => {
    start();
    mkdirSync(join(root, 'plain'));
    for (const [fields, why] of [
      [{ repo: 'repo' }, 'absolute'],
      [{ repo: '~/repo' }, 'absolute'],
      [{ repo: join(root, 'plain') }, 'git work tree'],
      [{ repo, branch: 'ghost' }, 'no branch ghost'],
    ] as const) {
      const r = await upload({ name: 'prd', ...fields });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toContain(why);
      expect(existsSync(join(home, 'prd'))).toBe(false);
    }
  });

  test('an absolute path links the new design, on the given branch or the checked-out one; the page gets folder and branch only', async () => {
    start();
    git(repo, 'branch', 'dev');
    expect((await upload({ name: 'a', repo })).status).toBe(202);
    expect(readLinks(join(home, 'a'))).toEqual([{ repo, branch: 'main' }]);
    expect((await upload({ name: 'b', repo, branch: 'dev' })).status).toBe(202);
    expect(readLinks(join(home, 'b'))).toEqual([{ repo, branch: 'dev' }]);
    const doc = await fetch(`${new URL(server!.url).origin}/d/b/api/doc`);
    const body = await doc.text();
    expect(JSON.parse(body).refs.repos).toEqual([{ folder: 'repo', branch: 'dev' }]);
    expect(body).not.toContain(repo);
  });

  test('without the field, no link', async () => {
    start();
    expect((await upload({ name: 'prd' })).status).toBe(202);
    expect(existsSync(join(home, 'prd', LOCAL_FILE))).toBe(false);
  });
});
