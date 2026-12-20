// A PRD design's state (src/prd.ts): prd.json, and the PRD sources as Markdown files for the agent.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRD_FILE, prdMarkdown, readPrd, readPrdDetailed, writePrd, type PrdState } from '../src/prd.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-prd-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('written and read back', () => {
  const s: PrdState = {
    sources: ['source/a.md'],
    pieces: [{ id: 'api', title: 'Booking API', summary: 'Create and cancel' }],
    scope: { picked: ['api'], note: 'Only the API' },
    generated: 3,
    generatedFrom: ['https://x.example/1'],
  };
  writePrd(dir, s);
  expect(readPrd(dir)).toEqual(s);
});

test('no file is no state; a broken one is no state, with the reason', () => {
  expect(readPrdDetailed(dir)).toEqual({ state: null });
  writeFileSync(join(dir, PRD_FILE), '{"sources": 3}');
  expect(readPrdDetailed(dir).state).toBeNull();
  expect(readPrdDetailed(dir).problem).toContain('sources');
  writeFileSync(join(dir, PRD_FILE), '{nope');
  expect(readPrdDetailed(dir).problem).toBeTruthy();
});

test('each source becomes prd/<n>-<slug>.md, HTML converted', () => {
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'a.md'), '# Group booking\n\nUp to six.\n');
  writeFileSync(join(dir, 'source', 'confluence-1.html'), '<h1>Seat rules</h1><p>Seats are held <b>10 minutes</b>.</p>');
  writePrd(dir, { sources: ['source/a.md', 'source/confluence-1.html'], pieces: null, scope: null, generated: null });
  const files = prdMarkdown(dir);
  expect(files.map(f => f.name)).toEqual(['prd/1-Group-booking.md', 'prd/2-Seat-rules.md']);
  expect(files[0]!.md).toContain('Up to six.');
  expect(files[1]!.md).toContain('**10 minutes**');
});

test('a source a check saved (confluence-<id>-v<n>.html) is replaced by a refresh like any page source', async () => {
  const { addRef } = await import('../src/refs.ts');
  const { refreshSources } = await import('../src/prd.ts');
  const url = 'https://acme.atlassian.net/wiki/spaces/X/pages/1/A';
  addRef(dir, { url, kind: 'page', role: 'prd' });
  mkdirSync(join(dir, 'source'), { recursive: true });
  writeFileSync(join(dir, 'source', 'a.md'), '# A\n');
  writeFileSync(join(dir, 'source', 'confluence-1-v3.html'), '<h1>old</h1>');
  writePrd(dir, { sources: ['source/a.md', 'source/confluence-1-v3.html'], pieces: null, scope: null, generated: null });
  const page = { title: 'A', input: { filename: 'confluence-1.html', bytes: Buffer.from('<h1>new</h1>') }, images: 0, macros: [], version: 4, design: null };
  const r = await refreshSources(dir, async () => page);
  expect(r.sources).toEqual(['source/a.md', 'source/confluence-1-v4.html']);
  expect(r.seen).toEqual([{ url, seen: { version: 4, source: 'source/confluence-1-v4.html' } }]);
});
