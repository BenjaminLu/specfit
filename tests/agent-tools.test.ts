// What Chat and Discuss make of Claude Code's own tools (src/agent-tools.ts): steps, the guard on the
// design's folder, the person's allow, and the system text with the linked repos.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowText, detailCut, detailOf, guardedEdit, hostsIn, stepOf, toolsText, trustedHosts } from '../src/agent-tools.ts';
import { addRef } from '../src/refs.ts';
import { addLink } from '../src/link.ts';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-tools-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('stepOf', () => {
  test('a kind and one line for each tool', () => {
    expect(stepOf('WebSearch', { query: 'stripe  refunds\n' })).toEqual({ tool: 'WebSearch', kind: 'web', summary: 'stripe refunds' });
    expect(stepOf('WebFetch', { url: 'https://docs.example/r' })).toEqual({ tool: 'WebFetch', kind: 'web', summary: 'https://docs.example/r' });
    expect(stepOf('Bash', { command: 'git log -S x' }).kind).toBe('git');
    expect(stepOf('Bash', { command: 'cd "~/code/api" && gh pr view 812' })).toEqual({ tool: 'Bash', kind: 'gh', summary: '~/code/api · gh pr view 812' });
    expect(stepOf('Bash', { command: 'curl -s x' }).kind).toBe('bash');
    expect(stepOf('Grep', { pattern: 'refund', path: '/src' })).toEqual({ tool: 'Grep', kind: 'read', summary: 'refund · /src' });
    expect(stepOf('TodoWrite', {})).toEqual({ tool: 'TodoWrite', kind: 'other', summary: '' });
    expect(stepOf('Bash', { command: 'x'.repeat(500) }).summary).toHaveLength(301);
  });

  test('the detail is the command, or the input as JSON', () => {
    expect(detailOf('Bash', { command: 'a\nb' })).toBe('a\nb');
    expect(detailOf('WebFetch', { url: 'u' })).toBe('{\n  "url": "u"\n}');
    expect(detailCut('Bash', { command: 'x'.repeat(4000) })).toBe(false);
    expect(detailCut('Bash', { command: 'x'.repeat(4001) })).toBe(true);
    expect(detailCut('Write', { file_path: '/a', content: 'x'.repeat(5000) })).toBe(true);
  });
});

describe('guardedEdit', () => {
  test("an edit tool's path inside the design folder, however written; not elsewhere, and not other tools", () => {
    const design = join(dir, 'booking');
    mkdirSync(join(design, 'files'), { recursive: true });
    symlinkSync(design, join(dir, 'link'));
    expect(guardedEdit('Write', { file_path: join(design, 'design.md') }, design, dir)).toBe(true);
    expect(guardedEdit('Edit', { file_path: 'booking/files/a.md' }, design, dir)).toBe(true);
    expect(guardedEdit('Write', { file_path: join(dir, 'link', 'new', 'x.md') }, design, dir)).toBe(true);
    expect(guardedEdit('NotebookEdit', { notebook_path: join(design, 'n.ipynb') }, design, dir)).toBe(true);
    expect(guardedEdit('Write', { file_path: join(dir, 'booking-2', 'x') }, design, dir)).toBe(false);
    expect(guardedEdit('Read', { file_path: join(design, 'design.md') }, design, dir)).toBe(false);
    expect(guardedEdit('Write', { file_path: join(design, 'x') }, undefined, dir)).toBe(false);
  });
});

test("allowText quotes the call in the person's language", () => {
  expect(allowText('rm -rf /tmp/x', 'zh-TW')).toBe('允許執行：`rm -rf /tmp/x`請再執行一次。');
  expect(allowText('echo `x`', 'en')).toBe('I allow this exact call: `` echo `x` `` Please run it again.');
  expect(allowText('a\nb', 'en')).toBe('I allow this exact call: \n```\na\nb\n```\n Please run it again.');
  // A cut detail is not the call: it is never quoted as one.
  expect(() => allowText(`${'x'.repeat(4000)}…`, 'en')).toThrow();
});

test('toolsText names the design folder, each linked repo with its branch and origin, and the rules', () => {
  const design = join(dir, 'booking');
  const repo = join(dir, 'api');
  mkdirSync(design);
  mkdirSync(repo);
  const git = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/acme/api.git');
  addLink(design, { repo, branch: 'main' });
  const text = toolsText(design);
  expect(text).toContain(`- ${repo} (branch main, origin https://github.com/acme/api.git)`);
  expect(text).toContain(`Never write, edit or delete anything in the design's own folder (${design}`);
  expect(text).toContain('use git in that local clone');
  expect(text).toContain('Otherwise use gh');
  expect(text).toContain('`Sources: `');
  // The browser: the person's own Chrome, to read; acting only on their word; how to reach it.
  expect(text).toContain("the person's own Chrome, logged in as them");
  expect(text).toContain('Never click, type, comment, edit, approve or submit anything');
  expect(text).toContain('read only');
  expect(text).toContain('chrome://inspect/#remote-debugging');
  expect(toolsText(join(dir, 'other'))).toContain('This design has no linked repository.');
});

test("the browser's trusted hosts: the design's references, its linked repos' origins, and hosts in the person's own words", () => {
  const design = join(dir, 'booking');
  const repo = join(dir, 'api');
  mkdirSync(design);
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.example:acme/api.git']);
  addLink(design, { repo, branch: 'main' });
  addRef(design, { url: 'https://acme.atlassian.net/wiki/spaces/X/pages/1', kind: 'page' });
  const hosts = trustedHosts(design, ['look at https://Docs.Acme.example/refunds and staging.acme.io please']);
  expect([...hosts].sort()).toEqual(['acme.atlassian.net', 'docs.acme.example', 'github.example', 'staging.acme.io']);
  expect(hostsIn('no host here: just words, and an agent')).toEqual([]);
  expect(hostsIn('http://localhost:5173/s/x')).toEqual(['localhost']);
});
