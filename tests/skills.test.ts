// `specfit skills install`, run as a command with HOME set to a temp folder: never the
// real ~/.claude or ~/.codex.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skillsDir } from '../src/skills-install.ts';

const bin = join(import.meta.dir, '../bin/specfit.ts');
const shipped = join(import.meta.dir, '../skills');
const NAMES = ['design-apply', 'design-chat', 'design-import'];

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'specfit-home-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const run = (...args: string[]) => {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const r = spawnSync(process.execPath, [bin, 'skills', 'install', ...args], { cwd: home, encoding: 'utf8', env });
  return { status: r.status, out: r.stdout + r.stderr };
};
const claudeSkills = () => join(home, '.claude', 'skills');

describe('specfit skills install', () => {
  test('the skills folder comes from HOME, CLAUDE_CONFIG_DIR or CODEX_HOME', () => {
    expect(skillsDir('claude', { HOME: '/h' })).toBe('/h/.claude/skills');
    expect(skillsDir('codex', { HOME: '/h' })).toBe('/h/.codex/skills');
    expect(skillsDir('claude', { HOME: '/h', CLAUDE_CONFIG_DIR: '/c' })).toBe('/c/skills');
    expect(skillsDir('codex', { HOME: '/h', CODEX_HOME: '/x' })).toBe('/x/skills');
  });

  test('--claude (the default) copies every shipped skill and says where; a second run changes nothing', () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(readdirSync(claudeSkills()).sort()).toEqual(NAMES);
    for (const n of NAMES) {
      expect(readFileSync(join(claudeSkills(), n, 'SKILL.md'), 'utf8')).toBe(readFileSync(join(shipped, n, 'SKILL.md'), 'utf8'));
      expect(r.out).toContain(`${n}: installed in ${join(claudeSkills(), n)}`);
    }
    const again = run('--claude');
    expect(again.status).toBe(0);
    for (const n of NAMES) expect(again.out).toContain(`${n}: already up to date`);
    expect(existsSync(join(home, '.codex'))).toBe(false);
  });

  test('--codex installs into ~/.codex/skills', () => {
    const r = run('--codex');
    expect(r.status).toBe(0);
    expect(readdirSync(join(home, '.codex', 'skills')).sort()).toEqual(NAMES);
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  test('a different skill already there is kept, with a diff summary, until --force; other files in it stay', () => {
    run();
    const mine = join(claudeSkills(), 'design-chat', 'SKILL.md');
    const edited = readFileSync(mine, 'utf8').replace(/\n[^\n]*\n/, '\nmy own line\nanother line\n');
    writeFileSync(mine, edited);
    writeFileSync(join(claudeSkills(), 'design-chat', 'notes.md'), 'mine\n');
    rmSync(join(claudeSkills(), 'design-apply'), { recursive: true });

    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toContain('design-chat: a different version is already in');
    expect(r.out).toContain('SKILL.md: replacing it adds 1 line and removes 2');
    expect(r.out).toContain('Nothing was installed');
    expect(r.out).toContain("To replace it with Specfit's: specfit skills install --force");
    expect(readFileSync(mine, 'utf8')).toBe(edited);
    // nothing at all, not even the missing one
    expect(existsSync(join(claudeSkills(), 'design-apply'))).toBe(false);

    const f = run('--force');
    expect(f.status).toBe(0);
    expect(f.out).toContain('design-chat: replaced in');
    expect(f.out).toContain('design-apply: installed in');
    expect(readFileSync(mine, 'utf8')).toBe(readFileSync(join(shipped, 'design-chat', 'SKILL.md'), 'utf8'));
    expect(readFileSync(join(claudeSkills(), 'design-chat', 'notes.md'), 'utf8')).toBe('mine\n');
  });

  test('the refusal for Codex names --codex in the command to force it', () => {
    run('--codex');
    const mine = join(home, '.codex', 'skills', 'design-chat', 'SKILL.md');
    writeFileSync(mine, 'mine\n');
    const r = run('--codex');
    expect(r.status).toBe(1);
    expect(r.out).toContain("To replace it with Specfit's: specfit skills install --codex --force");
    expect(run('--codex', '--force').status).toBe(0);
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  test('never follows a link inside the skills folder, even with --force', () => {
    const outside = join(home, 'elsewhere');
    mkdirSync(outside);
    writeFileSync(join(outside, 'SKILL.md'), 'not yours\n');
    mkdirSync(claudeSkills(), { recursive: true });
    symlinkSync(outside, join(claudeSkills(), 'design-apply'));
    for (const args of [[], ['--force']]) {
      const r = run(...args);
      expect(r.status).toBe(1);
      expect(r.out).toContain('link');
      expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('not yours\n');
      expect(readdirSync(outside)).toEqual(['SKILL.md']);
    }
    // a linked file inside a real skill folder too
    rmSync(join(claudeSkills(), 'design-apply'));
    mkdirSync(join(claudeSkills(), 'design-apply'));
    symlinkSync(join(outside, 'SKILL.md'), join(claudeSkills(), 'design-apply', 'SKILL.md'));
    const r = run('--force');
    expect(r.status).toBe(1);
    expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('not yours\n');
    expect(lstatSync(join(claudeSkills(), 'design-apply', 'SKILL.md')).isSymbolicLink()).toBe(true);
  });

  test('the skills folder itself may be a link (a dotfiles repo): installs into where it points', () => {
    const dotfiles = join(home, 'dotfiles', 'skills');
    mkdirSync(dotfiles, { recursive: true });
    mkdirSync(join(home, '.claude'));
    symlinkSync(dotfiles, claudeSkills());
    expect(run().status).toBe(0);
    expect(readdirSync(dotfiles).sort()).toEqual(NAMES);
  });

  test('bad arguments are refused', () => {
    expect(run('--claude', '--codex').status).toBe(1);
    expect(run('--nope').status).toBe(1);
    const r = spawnSync(process.execPath, [bin, 'skills'], { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('install');
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });
});
