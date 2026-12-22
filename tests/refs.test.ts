// A design's references (src/refs.ts): pages, Figma files and repos, kept in .local.json and
// mirrored into a marked References section of design.md.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addLink, LOCAL_FILE, readLinks } from '../src/link.ts';
import { addRef, canonicalUrl, readRefs, referencesMarkdown, refKind, REFS_END, REFS_START, removeRef, setFollow, setIssueSnapshot, setRole, setSeen, shortUrl, withReferences } from '../src/refs.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-refs-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PRD = 'https://acme.atlassian.net/wiki/spaces/PM/pages/12345/Group+class+booking';
const FIG = 'https://www.figma.com/design/AbC123/Group-booking';

test('a Figma address is a figma reference, a GitHub issue or PR an issue, a Confluence page a page, anything else a link', () => {
  expect(refKind(FIG)).toBe('figma');
  expect(refKind('https://figma.com/file/x/Y')).toBe('figma');
  expect(refKind(PRD)).toBe('page');
  expect(refKind('https://github.com/acme/x/issues/3')).toBe('issue');
  expect(refKind('https://github.com/acme/x/pull/4')).toBe('issue');
  expect(refKind('https://github.com/acme/x')).toBe('link');
  expect(refKind('https://acme.atlassian.net/browse/EX-1')).toBe('link');
  expect(refKind('https://notfigma.com/x')).toBe('link');
});

test('a page kept before links existed that is not on Confluence is a link now, unless it is a PRD, which is never followed', () => {
  writeFileSync(join(dir, LOCAL_FILE), JSON.stringify({ refs: [
    { url: 'https://docs.google.com/document/d/1/edit', kind: 'page', follow: true },
    { url: 'https://docs.example.com/prd', kind: 'page', role: 'prd', follow: true },
    { url: PRD, kind: 'page', follow: true },
  ] }));
  expect(readRefs(dir).map(r => [r.kind, r.role ?? null, r.follow])).toEqual([['link', null, false], ['page', 'prd', false], ['page', null, true]]);
  // Its role may change and it stays a page; it is never followed, whatever is asked.
  setRole(dir, 'https://docs.example.com/prd', 'design');
  setFollow(dir, 'https://docs.example.com/prd', true);
  expect(readRefs(dir)[1]).toMatchObject({ kind: 'page', role: 'design', follow: false });
});

test('an issue stopped and followed again is followed', () => {
  addRef(dir, { url: 'https://github.com/acme/x/issues/3', kind: 'issue' });
  setFollow(dir, 'https://github.com/acme/x/issues/3', false);
  expect(readRefs(dir)[0]!.follow).toBe(false);
  setFollow(dir, 'https://github.com/acme/x/issues/3', true);
  expect(readRefs(dir)[0]!.follow).toBe(true);
});

test('issues kept under other addresses of the same issue are read as one', () => {
  writeFileSync(join(dir, LOCAL_FILE), JSON.stringify({ refs: [
    { url: 'https://www.github.com/Acme/X/pull/5/files', kind: 'page', follow: true },
    { url: 'https://github.com/acme/x/pull/5', kind: 'issue', follow: true },
  ] }));
  expect(readRefs(dir).map(r => r.url)).toEqual(['https://github.com/acme/x/pull/5']);
});

test('an issue has one address: www, /files and a query make the same one', () => {
  expect(canonicalUrl('https://www.github.com/Acme/X/pull/5/files?w=1#r')).toBe('https://github.com/acme/x/pull/5');
  expect(canonicalUrl('https://github.com/acme/x/issues/3')).toBe('https://github.com/acme/x/issues/3');
  expect(canonicalUrl(PRD)).toBe(PRD);
});

test('issues are followed, links are not; an issue kept as a page before is an issue', () => {
  const d = mkdtempSync(join(tmpdir(), 'specfit-refs-kind-'));
  try {
    addRef(d, { url: 'https://github.com/acme/x/issues/3', kind: 'issue' });
    addRef(d, { url: 'https://notfigma.com/x', kind: 'link' });
    writeFileSync(join(d, '.local.json'), JSON.stringify({ refs: [...JSON.parse(readFileSync(join(d, '.local.json'), 'utf8')).refs, { url: 'https://github.com/acme/x/pull/9', kind: 'page', follow: true }] }));
    expect(readRefs(d).map(r => [r.kind, r.follow])).toEqual([['issue', true], ['link', false], ['issue', true]]);
    setIssueSnapshot(d, 'https://github.com/acme/x/issues/3', { version: 1, source: 'source/github-acme--x-3.md' }, { title: 'T', state: 'OPEN', comments: 2, at: '2026-12-22T00:00:00.000Z' });
    expect(readRefs(d)[0]).toEqual({ url: 'https://github.com/acme/x/issues/3', kind: 'issue', follow: true, seen: { version: 1, source: 'source/github-acme--x-3.md' }, issue: { title: 'T', state: 'OPEN', comments: 2, at: '2026-12-22T00:00:00.000Z' } });
    expect(referencesMarkdown(readRefs(d), [])).toContain('- Issue: [github.com/…/issues/3](https://github.com/acme/x/issues/3)\n- Link: [notfigma.com/x](https://notfigma.com/x)\n- PR: [github.com/…/pull/9](https://github.com/acme/x/pull/9)');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('an address reads short: the host, then the last two parts of the path', () => {
  expect(shortUrl(PRD)).toBe('acme.atlassian.net/…/12345/Group+class+booking');
  expect(shortUrl('https://example.com/a')).toBe('example.com/a');
});

describe('kept in .local.json', () => {
  test('add, add again, mark as PRD, remove', () => {
    expect(addRef(dir, { url: PRD, kind: 'page' })).toBe(true);
    expect(addRef(dir, { url: PRD, kind: 'page' })).toBe(false);
    expect(addRef(dir, { url: FIG, kind: 'figma' })).toBe(true);
    expect(setRole(dir, PRD, 'prd')).toBe(true);
    expect(readRefs(dir)).toEqual([{ url: PRD, kind: 'page', role: 'prd', follow: true }, { url: FIG, kind: 'figma', follow: false }]);
    expect(setRole(dir, PRD, null)).toBe(true);
    expect(readRefs(dir)[0]).toEqual({ url: PRD, kind: 'page', follow: true });
    expect(removeRef(dir, PRD)).toBe(true);
    expect(removeRef(dir, PRD)).toBe(false);
    expect(readRefs(dir)).toEqual([{ url: FIG, kind: 'figma', follow: false }]);
  });

  test('links and refs keep each other, and other keys', () => {
    writeFileSync(join(dir, LOCAL_FILE), JSON.stringify({ links: [{ repo: '/r', branch: 'main' }], mine: 1 }));
    addRef(dir, { url: PRD, kind: 'page', role: 'prd' });
    expect(readLinks(dir)).toEqual([{ repo: '/r', branch: 'main' }]);
    addLink(dir, { repo: '/s', branch: 'dev' });
    expect(readRefs(dir)).toEqual([{ url: PRD, kind: 'page', role: 'prd', follow: true }]);
    expect(JSON.parse(readFileSync(join(dir, LOCAL_FILE), 'utf8')).mine).toBe(1);
  });

  test('old prd:true reads as role prd, followed, no seen', () => {
    writeFileSync(join(dir, LOCAL_FILE), JSON.stringify({ refs: [{ url: PRD, kind: 'page', prd: true }, { url: FIG, kind: 'figma' }] }));
    expect(readRefs(dir)).toEqual([{ url: PRD, kind: 'page', role: 'prd', follow: true }, { url: FIG, kind: 'figma', follow: false }]);
  });

  test('a Figma file is never followed', () => {
    addRef(dir, { url: FIG, kind: 'figma' });
    expect(setFollow(dir, FIG, true)).toBe(true);
    expect(readRefs(dir)[0]!.follow).toBe(false);
    expect(setFollow(dir, 'https://nowhere.example/x', true)).toBe(false);
  });

  test('setFollow false keeps seen', () => {
    addRef(dir, { url: PRD, kind: 'page' });
    setSeen(dir, PRD, { version: 9, source: 'prd-1.md', design: 14 }, 11);
    setFollow(dir, PRD, false);
    expect(readRefs(dir)[0]).toEqual({ url: PRD, kind: 'page', follow: false, seen: { version: 9, source: 'prd-1.md', design: 14 }, latest: 11 });
    setSeen(dir, PRD, { version: 11, source: 'prd-1.md' }, null);
    expect(readRefs(dir)[0]!.latest).toBeUndefined();
  });

  test('a broken file is no reference, not a crash', () => {
    writeFileSync(join(dir, LOCAL_FILE), '{nope');
    expect(readRefs(dir)).toEqual([]);
  });
});

describe('the References section', () => {
  test('a start marker whose end was lost is left alone, and the captain\'s text after it survives the next two syncs', () => {
    const md = `# T\n\n${REFS_START}\n## References\n\nMy own paragraph.\n`;
    const s1 = referencesMarkdown([{ url: 'https://a.atlassian.net/wiki/x', kind: 'page', role: 'prd', follow: true }], []);
    const once = withReferences(md, s1);
    expect(once).toContain('My own paragraph.');
    const twice = withReferences(once, referencesMarkdown([], []) || s1.replace('PRD', 'Page'));
    expect(twice).toContain('My own paragraph.');
    expect(withReferences(twice, '')).toContain('My own paragraph.');
  });

  const section = referencesMarkdown(
    [{ url: PRD, kind: 'page', role: 'prd', follow: true }, { url: FIG, kind: 'figma', follow: false }, { url: 'https://example.com/notes', kind: 'page', follow: true }],
    [{ repo: '/code/booking-api', branch: 'feat/group-booking' }],
  );

  test('referencesMarkdown shows role and version', () => {
    const s = referencesMarkdown(
      [
        { url: PRD, kind: 'page', role: 'prd', follow: true, seen: { version: 9, source: 's' } },
        { url: 'https://acme.atlassian.net/wiki/spaces/X/pages/2/D', kind: 'page', role: 'design', follow: true, seen: { version: 14, source: 's' } },
        { url: 'https://example.com/notes', kind: 'page', follow: true },
      ],
      [],
    );
    expect(s).toContain(`- PRD: [acme.atlassian.net/…/12345/Group+class+booking](${PRD}) · v9`);
    expect(s).toContain('- Design: [acme.atlassian.net/…/2/D](https://acme.atlassian.net/wiki/spaces/X/pages/2/D) · v14');
    expect(s).toContain('- Page: [example.com/notes](https://example.com/notes)\n');
  });

  test('lists each kind, between the markers', () => {
    expect(section).toBe(
      [
        REFS_START,
        '## References',
        '',
        `- PRD: [acme.atlassian.net/…/12345/Group+class+booking](${PRD})`,
        `- Figma: [www.figma.com/…/AbC123/Group-booking](${FIG})`,
        '- Page: [example.com/notes](https://example.com/notes)',
        '- Repo: `booking-api` @ `feat/group-booking`',
        REFS_END,
      ].join('\n'),
    );
    expect(referencesMarkdown([], [])).toBe('');
  });

  test('is added at the end when there is none', () => {
    expect(withReferences('# Title\n', section)).toBe(`# Title\n\n${section}\n`);
  });

  test('rewrites only what lies between the markers', () => {
    const before = '# Title\n\nThe captain wrote this.\n\n';
    const after = '\n\nAnd this, after it.\n';
    const md = `${before}${REFS_START}\n## References\n\n- old\n${REFS_END}${after}`;
    expect(withReferences(md, section)).toBe(`${before}${section}${after}`);
  });

  test('an empty section removes the markers and what is between them, nothing else', () => {
    const md = `# Title\n\nText.\n\n${section}\n\nMore.\n`;
    expect(withReferences(md, '')).toBe('# Title\n\nText.\n\nMore.\n');
    expect(withReferences('# Title\n', '')).toBe('# Title\n');
  });
});
