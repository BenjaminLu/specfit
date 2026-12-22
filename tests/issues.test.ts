// GitHub issues and pull requests as references (src/issues.ts): addresses, the snapshot, reading through gh.
import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ghIssues, ISSUE_MAX_BYTES, issueMarkdown, parseIssueUrl, snapshotName, type Issue } from '../src/issues.ts';

test('an issue or a pull request on github.com is an issue address; anything else is not', () => {
  expect(parseIssueUrl('https://github.com/acme/demo-app/issues/42')).toEqual({ owner: 'acme', repo: 'demo-app', number: 42, pull: false });
  expect(parseIssueUrl('https://github.com/acme/demo.api/pull/57/files#diff-1')).toEqual({ owner: 'acme', repo: 'demo.api', number: 57, pull: true });
  expect(parseIssueUrl('https://www.github.com/acme/x/issues/1?q=1')).toEqual({ owner: 'acme', repo: 'x', number: 1, pull: false });
  for (const bad of [
    'http://github.com/acme/x/issues/1',
    'https://github.com.evil.example/acme/x/issues/1',
    'https://gist.github.com/acme/x/issues/1',
    'https://github.com/acme/x/issues',
    'https://github.com/acme/x/issues/0',
    'https://github.com/acme/x/issues/1e3',
    'https://github.com/acme/../issues/1',
    'https://github.com/-acme/x/issues/1',
    'https://github.com/ac--me/x/issues/1',
    'https://github.com/acme-/x/issues/1',
    'https://github.com/acme/x/discussions/1',
    'https://github.com:8443/acme/x/issues/1',
    'https://user@github.com/acme/x/issues/1',
    'not an address',
  ])
    expect(parseIssueUrl(bad)).toBeNull();
});

test('the snapshot file is named after the repo and the number', () => {
  expect(snapshotName({ owner: 'acme', repo: 'demo.app', number: 42, pull: false })).toBe('source/github-acme--demo.app-42.md');
  expect(snapshotName({ owner: 'Acme', repo: 'x', number: 7, pull: true })).toBe('source/github-acme--x-7.md');
});

const issue = (over: Partial<Issue> = {}): Issue => ({
  url: 'https://github.com/acme/demo-app/issues/42',
  repo: 'acme/demo-app',
  number: 42,
  pull: false,
  title: 'Booking form should ask for a phone number',
  state: 'OPEN',
  author: 'mei',
  labels: ['booking', 'frontend'],
  body: 'Add a phone field.',
  comments: [
    { author: 'leo', at: '2026-12-18T09:00:00Z', body: 'The API will need it too.' },
    { author: 'mei', at: '2026-12-19T10:00:00Z', body: 'Yes, required within 48 hours.' },
  ],
  ...over,
});

test('the snapshot has the title, the state, the labels, the body and every comment', () => {
  expect(issueMarkdown(issue())).toBe(
    [
      '# Booking form should ask for a phone number',
      '',
      'acme/demo-app#42 · Open · issue opened by mei · labels: booking, frontend',
      'https://github.com/acme/demo-app/issues/42',
      '',
      'Add a phone field.',
      '',
      '## Comments (2)',
      '',
      '### leo · 2026-12-18',
      '',
      'The API will need it too.',
      '',
      '### mei · 2026-12-19',
      '',
      'Yes, required within 48 hours.',
      '',
    ].join('\n'),
  );
  const pr = issueMarkdown(issue({ pull: true, state: 'MERGED', labels: [], comments: [], body: '' }));
  expect(pr).toContain('acme/demo-app#42 · Merged · pull request opened by mei\n');
  expect(pr).toContain('_No description._');
  expect(pr).toContain('## Comments (0)');
});

test('a long thread keeps the newest comments and says how many were left out', () => {
  const comments = Array.from({ length: 400 }, (_, i) => ({ author: `u${i}`, at: '2026-12-01T00:00:00Z', body: `comment ${i} ${'x'.repeat(200)}` }));
  const md = issueMarkdown(issue({ comments, body: 'b'.repeat(100_000) }));
  expect(Buffer.byteLength(md)).toBeLessThanOrEqual(ISSUE_MAX_BYTES);
  expect(md).toContain('## Comments (400)');
  expect(md).toContain('comment 399');
  expect(md).not.toContain('comment 0 ');
  expect(md).toMatch(/_\d+ earlier comments are not shown here; open the issue for them\._/);
  expect(md).toContain('_The description is cut here; open the issue for the rest._');
});

test('a title with line breaks stays one heading', () => {
  expect(issueMarkdown(issue({ title: 'a\n# b\r\nc' })).split('\n')[0]).toBe('# a # b c');
});

/** A gh that prints what a script says: never the real one. */
function fakeGh(script: string): string {
  const d = mkdtempSync(join(tmpdir(), 'specfit-gh-'));
  const p = join(d, 'gh');
  writeFileSync(p, `#!/bin/sh\n${script}\n`);
  chmodSync(p, 0o755);
  return p;
}

test('gh is asked for the issue as JSON, with no shell, and its answer becomes an Issue', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'specfit-gh-log-')), 'args');
  const gh = fakeGh(`printf '%s\\n' "$@" > '${log}'\ncat <<'EOF'\n{"title":"T","state":"CLOSED","author":{"login":"mei"},"labels":[{"name":"a"}],"body":"B","comments":[{"author":{"login":"leo"},"createdAt":"2026-12-18T09:00:00Z","body":"C"}],"url":"https://github.com/acme/x/issues/3"}\nEOF`);
  const i = await ghIssues(gh).read('https://github.com/acme/x/issues/3');
  expect(i).toEqual({ url: 'https://github.com/acme/x/issues/3', repo: 'acme/x', number: 3, pull: false, title: 'T', state: 'CLOSED', author: 'mei', labels: ['a'], body: 'B', comments: [{ author: 'leo', at: '2026-12-18T09:00:00Z', body: 'C' }] });
  expect(readFileSync(log, 'utf8')).toBe('issue\nview\n3\n--repo\ngithub.com/acme/x\n--json\ntitle,state,author,labels,body,comments\n');
  await ghIssues(gh).read('https://github.com/acme/x/pull/4');
  expect(readFileSync(log, 'utf8').split('\n')[0]).toBe('pr');
});

test('GH_HOST does not send the read to another host', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'specfit-gh-env-')), 'env');
  const gh = fakeGh(`echo "host=$GH_HOST" > '${log}'\necho '{"title":"T"}'`);
  const was = process.env.GH_HOST;
  process.env.GH_HOST = 'ghe.example.com';
  try {
    await ghIssues(gh).read('https://github.com/acme/x/issues/3');
  } finally {
    if (was === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = was;
  }
  expect(readFileSync(log, 'utf8')).toBe('host=\n');
});

test('gh not logged in, not installed, or answering nonsense says why', async () => {
  const out = await ghIssues(fakeGh(`echo 'To get started with GitHub CLI, please run:  gh auth login' >&2\nexit 4`)).read('https://github.com/acme/x/issues/3').catch(e => (e as Error).message);
  expect(out).toBe('gh is not logged in: run gh auth login in a terminal');
  const none = await ghIssues('/nonexistent/gh').read('https://github.com/acme/x/issues/3').catch(e => (e as Error).message);
  expect(none).toBe('gh is not installed: install the GitHub CLI, then run gh auth login');
  const other = await ghIssues(fakeGh(`echo 'GraphQL: Could not resolve to an issue or pull request with the number of 3.' >&2\nexit 1`)).read('https://github.com/acme/x/issues/3').catch(e => (e as Error).message);
  expect(other).toBe('gh: GraphQL: Could not resolve to an issue or pull request with the number of 3.');
  const junk = await ghIssues(fakeGh(`echo 'not json'`)).read('https://github.com/acme/x/issues/3').catch(e => (e as Error).message);
  expect(junk).toBe('gh answered something that is not an issue');
  const bad = await ghIssues(fakeGh('exit 0')).read('https://example.com/x').catch(e => (e as Error).message);
  expect(bad).toBe('https://example.com/x is not a GitHub issue or pull request');
});

test('a gh that hangs is stopped', async () => {
  const t = Date.now();
  const out = await ghIssues(fakeGh('exec sleep 30'), 300).read('https://github.com/acme/x/issues/3').catch(e => (e as Error).message);
  expect(out).toBe('gh did not answer within 0.3 s');
  expect(Date.now() - t).toBeLessThan(5000);
});
