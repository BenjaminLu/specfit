// Where designs live (src/home.ts), and the command working there.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { designHome, tildePath } from '../src/home.ts';

const bin = join(import.meta.dir, '../bin/specfit.ts');

test('home: default, override, here', () => {
  expect(designHome({ cwd: '/w', env: { HOME: '/u' } })).toBe('/u/Specfit');
  expect(designHome({ cwd: '/w', env: { HOME: '/u', SPECFIT_HOME: '/x' } })).toBe('/x');
  expect(designHome({ cwd: '/w', env: { HOME: '/u', SPECFIT_HOME: '/x' }, here: true })).toBe('/w/design');
});

test('home: an empty SPECFIT_HOME is unset, a relative one is taken from the current folder', () => {
  expect(designHome({ cwd: '/w', env: { HOME: '/u', SPECFIT_HOME: '' } })).toBe('/u/Specfit');
  expect(designHome({ cwd: '/w', env: { HOME: '/u', SPECFIT_HOME: 'specs' } })).toBe('/w/specs');
});

describe('in a temp folder', () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-home-')));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('tildePath: ~ under the home folder, however it is reached; absolute anywhere else', () => {
    expect(tildePath('/u/Specfit/coffee/design.md', '/u')).toBe('~/Specfit/coffee/design.md');
    expect(tildePath('/u/Specfit', '/u/')).toBe('~/Specfit');
    expect(tildePath('/user/x', '/u')).toBe('/user/x');
    expect(tildePath('/x/coffee/design.md', '/u')).toBe('/x/coffee/design.md');
    expect(tildePath('/x/coffee', '/')).toBe('/x/coffee');
    // The home folder is a symlink, and the path came resolved (a cwd does).
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'link'));
    expect(tildePath(join(root, 'real', 'app', 'design'), join(root, 'link'))).toBe('~/app/design');
  });

  const specfit = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [bin, ...args], { cwd: join(root, 'cwd'), env: { ...process.env, HOME: join(root, 'me'), SPECFIT_HOME: '', ...env }, encoding: 'utf8', timeout: 20_000 });

  test('specfit delete <name> moves the design to .trash and says where; none such is an error', () => {
    mkdirSync(join(root, 'cwd'));
    const home = join(root, 'me', 'Specfit');
    mkdirSync(join(home, 'coffee'), { recursive: true });
    writeFileSync(join(home, 'coffee', 'design.md'), '# Coffee\n');
    const r = specfit(['delete', 'coffee']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Deleted coffee: moved to ~\/Specfit\/\.trash\/coffee-\d{8}-\d{6}/);
    expect(existsSync(join(home, 'coffee'))).toBe(false);
    const again = specfit(['delete', 'coffee']);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('there is no design called coffee');
    expect(specfit(['delete']).status).toBe(1);
  });

  test('the command reads and writes ~/Specfit, SPECFIT_HOME or, with --here, ./design, and says where', () => {
    mkdirSync(join(root, 'cwd'));
    mkdirSync(join(root, 'me'));
    const places: [string[], Record<string, string>, string, string][] = [
      [[], {}, join(root, 'me', 'Specfit'), '~/Specfit'],
      [[], { SPECFIT_HOME: join(root, 'elsewhere') }, join(root, 'elsewhere'), join(root, 'elsewhere')],
      [['--here'], { SPECFIT_HOME: join(root, 'elsewhere') }, join(root, 'cwd', 'design'), join(root, 'cwd', 'design')],
    ];
    for (const [flags, env, home, shown] of places) {
      const none = specfit(['export', ...flags], env);
      expect(none.status).toBe(1);
      expect(none.stderr).toContain(`no design in ${shown} yet. Start one with: specfit <name>${flags.length ? ' --here' : ''}`);
      expect(existsSync(home)).toBe(false);

      mkdirSync(join(home, 'coffee'), { recursive: true });
      writeFileSync(join(home, 'coffee', 'design.md'), '# Coffee\n');
      const missing = specfit(['export', 'tea', ...flags], env);
      expect(missing.stderr).toContain(`no ${shown}/tea/design.md`);
      const r = specfit(['export', 'coffee', '--kind', 'handoff', ...flags], env);
      expect(r.stderr).toBe('');
      expect(r.stdout.trim()).toBe(join(home, 'coffee', 'export', 'handoff.md'));
      expect(readFileSync(join(home, 'coffee', 'export', 'handoff.md'), 'utf8')).toContain(`\`${shown}/coffee/design.md\``);
      rmSync(home, { recursive: true });
    }
  });

  test('a name that is in ./design is not made again in ~/Specfit: it says to use --here', () => {
    mkdirSync(join(root, 'cwd', 'design', 'coffee'), { recursive: true });
    mkdirSync(join(root, 'me'));
    writeFileSync(join(root, 'cwd', 'design', 'coffee', 'design.md'), '# Coffee\n');
    const r = specfit(['coffee', '--no-open', '--port', '0']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('specfit coffee --here');
    expect(existsSync(join(root, 'me', 'Specfit', 'coffee'))).toBe(false);
  });

  describe('designs an older build kept in <home>/design/<name>', () => {
    const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
    const home = () => join(root, 'h');
    const oldCoffee = () => {
      mkdirSync(join(home(), 'design', 'coffee'), { recursive: true });
      cpSync(fixture, join(home(), 'design', 'coffee', 'design.md'));
    };
    const real = () => readFileSync(fixture, 'utf8');
    const env = { SPECFIT_HOME: '' };
    const run = (args: string[]) => specfit(args, { ...env, SPECFIT_HOME: home() });

    test('opening it by name moves the real design first; no empty one takes its place', async () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      const c = spawn(process.execPath, [bin, 'coffee', '--no-open', '--port', '0'], { cwd: join(root, 'cwd'), env: { ...process.env, HOME: join(root, 'me'), SPECFIT_HOME: home() }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      c.stdout!.on('data', d => (out += d));
      c.stderr!.on('data', d => (out += d));
      try {
        const t0 = performance.now();
        while (!out.includes('Specfit:') && performance.now() - t0 < 10_000) await Bun.sleep(20);
      } finally {
        c.kill('SIGTERM');
      }
      expect(out).toContain('Moved design/coffee');
      expect(out).not.toContain('Created');
      expect(readFileSync(join(home(), 'coffee', 'design.md'), 'utf8')).toBe(real());
      expect(existsSync(join(home(), 'design', 'coffee'))).toBe(false);
    });

    test('exporting it by name finds it', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      const r = run(['export', 'coffee', '--kind', 'handoff']);
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe(join(home(), 'coffee', 'export', 'handoff.md'));
    });

    test('importing into that name sees the real design (it has blocks, so it is refused) and does not make a new one', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      writeFileSync(join(root, 'in.md'), '# Other\n');
      const r = run(['import', join(root, 'in.md'), '--name', 'coffee']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('has');
      expect(readFileSync(join(home(), 'coffee', 'design.md'), 'utf8')).toBe(real());
    });

    test('a name taken at the top is said, naming both paths', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      mkdirSync(join(home(), 'coffee'));
      writeFileSync(join(home(), 'coffee', 'design.md'), '# mine\n');
      const r = run(['export', 'coffee', '--kind', 'handoff']);
      expect(r.status).toBe(0);
      expect(r.stderr).toContain(join(home(), 'design', 'coffee'));
      expect(r.stderr).toContain(join(home(), 'coffee'));
      expect(r.stderr).toContain('already exists');
      expect(existsSync(join(home(), 'design', 'coffee', 'design.md'))).toBe(true);
    });

    test('one with a round running is left, said, and opening it by name is refused, not made empty', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      writeFileSync(join(home(), 'design', 'coffee', '.round.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      const r = run(['coffee', '--no-open', '--port', '0']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('round is running');
      expect(r.stderr).toContain('Stop the older Specfit');
      expect(existsSync(join(home(), 'coffee'))).toBe(false);
      expect(existsSync(join(home(), 'design', 'coffee', 'design.md'))).toBe(true);
    });

    test('one an older Specfit still has open is left, said with its address, and opening it by name is refused', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      writeFileSync(join(home(), 'design', 'coffee', '.server.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), url: 'http://127.0.0.1:59999' }));
      const r = run(['coffee', '--no-open', '--port', '0']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('a Specfit has it open (http://127.0.0.1:59999). Stop that Specfit');
      expect(existsSync(join(home(), 'coffee'))).toBe(false);
      expect(existsSync(join(home(), 'design', 'coffee', 'design.md'))).toBe(true);
    });

    test.skipIf(process.getuid?.() === 0)('one that cannot be moved is refused by name, not hidden by an empty design', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      oldCoffee();
      chmodSync(home(), 0o555);
      try {
        const r = run(['coffee', '--no-open', '--port', '0']);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('could not be moved');
        expect(existsSync(join(home(), 'coffee'))).toBe(false);
        expect(existsSync(join(home(), 'design', 'coffee', 'design.md'))).toBe(true);
      } finally {
        chmodSync(home(), 0o755);
      }
    });

    test.skipIf(process.getuid?.() === 0)('an unreadable <home>/design ends in a message, not a stack trace', () => {
      mkdirSync(join(root, 'cwd'));
      mkdirSync(join(root, 'me'));
      mkdirSync(join(home(), 'design'), { recursive: true });
      chmodSync(join(home(), 'design'), 0o000);
      try {
        const r = run(['export', 'x']);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('cannot read');
        expect(r.stderr).not.toContain('    at ');
      } finally {
        chmodSync(join(home(), 'design'), 0o755);
      }
    });
  });
});
