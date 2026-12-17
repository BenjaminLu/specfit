// A design's references (src/refs.ts): pages, Figma files and repos, kept in .local.json and
// mirrored into a marked References section of design.md.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addLink, LOCAL_FILE, readLinks } from '../src/link.ts';
import { addRef, readRefs, referencesMarkdown, refKind, REFS_END, REFS_START, removeRef, setPrd, shortUrl, withReferences } from '../src/refs.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-refs-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PRD = 'https://acme.atlassian.net/wiki/spaces/PM/pages/12345/Group+class+booking';
const FIG = 'https://www.figma.com/design/AbC123/Group-booking';

test('a Figma address is a figma reference, anything else a page', () => {
  expect(refKind(FIG)).toBe('figma');
  expect(refKind('https://figma.com/file/x/Y')).toBe('figma');
  expect(refKind(PRD)).toBe('page');
  expect(refKind('https://notfigma.com/x')).toBe('page');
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
    expect(setPrd(dir, PRD, true)).toBe(true);
    expect(readRefs(dir)).toEqual([{ url: PRD, kind: 'page', prd: true }, { url: FIG, kind: 'figma' }]);
    expect(setPrd(dir, PRD, false)).toBe(true);
    expect(readRefs(dir)[0]).toEqual({ url: PRD, kind: 'page' });
    expect(removeRef(dir, PRD)).toBe(true);
    expect(removeRef(dir, PRD)).toBe(false);
    expect(readRefs(dir)).toEqual([{ url: FIG, kind: 'figma' }]);
  });

  test('links and refs keep each other, and other keys', () => {
    writeFileSync(join(dir, LOCAL_FILE), JSON.stringify({ links: [{ repo: '/r', branch: 'main' }], mine: 1 }));
    addRef(dir, { url: PRD, kind: 'page', prd: true });
    expect(readLinks(dir)).toEqual([{ repo: '/r', branch: 'main' }]);
    addLink(dir, { repo: '/s', branch: 'dev' });
    expect(readRefs(dir)).toEqual([{ url: PRD, kind: 'page', prd: true }]);
    expect(JSON.parse(readFileSync(join(dir, LOCAL_FILE), 'utf8')).mine).toBe(1);
  });

  test('a broken file is no reference, not a crash', () => {
    writeFileSync(join(dir, LOCAL_FILE), '{nope');
    expect(readRefs(dir)).toEqual([]);
  });
});

describe('the References section', () => {
  test('a start marker whose end was lost is left alone, and the captain\'s text after it survives the next two syncs', () => {
    const md = `# T\n\n${REFS_START}\n## References\n\nMy own paragraph.\n`;
    const s1 = referencesMarkdown([{ url: 'https://a.atlassian.net/wiki/x', kind: 'page', prd: true }], []);
    const once = withReferences(md, s1);
    expect(once).toContain('My own paragraph.');
    const twice = withReferences(once, referencesMarkdown([], []) || s1.replace('PRD', 'Page'));
    expect(twice).toContain('My own paragraph.');
    expect(withReferences(twice, '')).toContain('My own paragraph.');
  });

  const section = referencesMarkdown(
    [{ url: PRD, kind: 'page', prd: true }, { url: FIG, kind: 'figma' }, { url: 'https://example.com/notes', kind: 'page' }],
    [{ repo: '/code/booking-api', branch: 'feat/group-booking' }],
  );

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
