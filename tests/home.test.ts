// Where designs live (src/home.ts), and the command working there.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

  test('the command reads and writes ~/Specfit, SPECFIT_HOME or, with --here, ./design, and says where', () => {
    mkdirSync(join(root, 'cwd'));
    mkdirSync(join(root, 'me'));
    const places: [string[], Record<string, string>, string, string][] = [
      [[], {}, join(root, 'me', 'Specfit'), '~/Specfit'],
      [[], { SPECFIT_HOME: join(root, 'elsewhere') }, join(root, 'elsewhere'), join(root, 'elsewhere')],
      [['--here'], { SPECFIT_HOME: join(root, 'elsewhere') }, join(root, 'cwd', 'design'), join(root, 'cwd', 'design')],
    ];
    for (const [flags, env, home, shown] of places) {
      const none = specfit([...flags, '--no-open'], env);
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
});
