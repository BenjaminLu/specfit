// The design written for the captain's part of a PRD (src/generate.ts, skill design-generate).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig } from '../src/agent.ts';
import type { Page } from '../src/confluence.ts';
import { generateDesign } from '../src/generate.ts';
import { ImportError, prepareImport } from '../src/importer.ts';
import { readPrd, refreshSources, writePrd } from '../src/prd.ts';
import { addRef, setSeen } from '../src/refs.ts';
import { saveSource } from '../src/importer.ts';
import { sourceMacro } from '../src/source-macro.ts';
import { DesignStore } from '../src/store.ts';

const fake = join(import.meta.dir, 'fake-agent.ts');
const cfg = (): AgentConfig => ({ agent: { command: [process.execPath, fake], loginHint: 'fake login' }, lang: 'en' });
const PRD = 'https://acme.atlassian.net/wiki/spaces/X/pages/1/Group+booking';
let home: string;
let dir: string;
let record: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'specfit-generate-'));
  record = join(home, 'prompt.txt');
  const prep = prepareImport(
    { filename: 'prd.md', bytes: Buffer.from('# Group booking\n\nThe secret PRD sentence.\n') },
    { home, name: 'g', kind: 'prd', refs: [{ url: PRD, kind: 'page', role: 'prd' }] },
  );
  dir = prep.dir;
  const s = readPrd(dir)!;
  writePrd(dir, {
    ...s,
    pieces: [
      { id: 'booking-api', title: 'Booking API', summary: 'Create and cancel group bookings' },
      { id: 'booking-ui', title: 'Booking UI', summary: 'The button' },
    ],
    scope: { picked: ['booking-api'], note: 'Payment is a call to the charge API.' },
  });
  process.env.FAKE_RECORD = record;
});
afterEach(() => {
  for (const k of ['FAKE_AGENT', 'FAKE_RECORD']) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

test('writes the design for the scope: blocks and a to-confirm comment, the title and references kept, one version noted generate', async () => {
  process.env.FAKE_AGENT = 'generate';
  const r = await generateDesign(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(true);
  const md = readFileSync(join(dir, 'design.md'), 'utf8');
  expect(md.startsWith('# Group booking')).toBe(true);
  expect(md).toContain('```flow id=booking-flow');
  expect(md).toContain('To confirm: how many seats');
  expect(md).toContain(`- PRD: [acme.atlassian.net/…/1/Group+booking](${PRD})`);
  const store = new DesignStore(dir);
  expect(store.history().at(-1)!.note).toBe('generate');
  expect(readPrd(dir)!.generated).toBe(store.read().version);
  expect(readPrd(dir)!.generatedFrom).toEqual([PRD]);
  const prompt = readFileSync(record, 'utf8');
  expect(prompt).toContain('Booking API: Create and cancel group bookings');
  expect(prompt).not.toContain('Booking UI: The button');
  expect(prompt).toContain('Payment is a call to the charge API.');
  expect(prompt).not.toContain('The secret PRD sentence.');
});

test('generate puts files/ beside repo/, names a PDF without reading it', async () => {
  process.env.FAKE_AGENT = 'generate';
  mkdirSync(join(dir, 'files'), { recursive: true });
  writeFileSync(join(dir, 'files/brief.md'), 'Seats are held for ten minutes.');
  writeFileSync(join(dir, 'files/spec.pdf'), '%PDF-1.4');
  const r = await generateDesign(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(true);
  const prompt = readFileSync(record, 'utf8');
  expect(prompt).toContain('Files the captain added to this design, and snapshots of the GitHub issues and pull requests it references (under references/), as background:');
  expect(prompt).toContain('files/brief.md');
  expect(prompt).toContain('files/spec.pdf (not read');
  expect(prompt).not.toContain('%PDF');
});

test('the agent touching the References section breaks the contract: nothing written', async () => {
  process.env.FAKE_AGENT = 'generate-break-refs';
  const before = readFileSync(join(dir, 'design.md'), 'utf8');
  const r = await generateDesign(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(false);
  expect((r as { detail: string }).detail).toContain('References section');
  expect(readPrd(dir)!.generated).toBeNull();
  expect(readFileSync(join(dir, 'design.md'), 'utf8')).toBe(before);
});

test('a regenerate that drops what an open comment points at breaks the contract: nothing written', async () => {
  process.env.FAKE_AGENT = 'generate';
  await generateDesign(dir, cfg(), { lang: 'en' });
  const before = readFileSync(join(dir, 'design.md'), 'utf8');
  expect(before).toContain('flow:booking-flow#pick');
  process.env.FAKE_AGENT = 'regenerate-drop';
  const r = await generateDesign(dir, cfg(), { lang: 'en', note: 'regenerate' });
  expect(r.ok).toBe(false);
  expect((r as { detail: string }).detail).toContain('flow:booking-flow#pick');
  expect(readFileSync(join(dir, 'design.md'), 'utf8')).toBe(before);
});

test('decisions from Discuss go in the prompt, as data', async () => {
  process.env.FAKE_AGENT = 'generate';
  await generateDesign(dir, cfg(), { lang: 'en', decisions: ['{"question":"Hold seats how long?","answer":"10 minutes"}'] });
  expect(readFileSync(record, 'utf8')).toMatch(/<decisions-[0-9a-f]+>\n\{"question":"Hold seats how long\?","answer":"10 minutes"\}\n<\/decisions-/);
});

describe('regenerate', () => {
  const page = (title: string, text: string): Page => ({ title, input: { filename: 'confluence-1.html', bytes: Buffer.from(`<h1>${title}</h1><p>${text}</p>`) }, images: 0, macros: [], version: null, design: null });

  test('the PRD pages are read again and kept as a new source; files not from an address stay', async () => {
    const r = await refreshSources(dir, async () => page('Group booking v2', 'Groups of up to eight.'));
    expect(r.notes).toEqual([]);
    expect(r.sources).toEqual(['source/prd.md', 'source/confluence-1.html']);
    expect(readFileSync(join(dir, 'source', 'confluence-1.html'), 'utf8')).toContain('up to eight');
  });

  test('a page that cannot be read throws, naming it, and nothing is saved', async () => {
    await expect(refreshSources(dir, async () => { throw new ImportError('the page needs a login', 'unsupported'); })).rejects.toThrow(PRD);
    expect(readPrd(dir)!.sources).toEqual(['source/prd.md']);
  });

  test('a PRD reference that is not a Confluence page is kept as a link, and said', async () => {
    addRef(dir, { url: 'https://www.figma.com/design/x/Y', kind: 'figma' });
    addRef(dir, { url: 'https://example.com/prd', kind: 'page', role: 'prd' });
    const r = await refreshSources(dir, async () => page('Group booking', 'x'));
    expect(r.notes).toEqual(['https://example.com/prd: kept as a link, not read (only Confluence pages are read)']);
  });

  test('regenerate makes one new version noted regenerate, with the decisions in the prompt', async () => {
    process.env.FAKE_AGENT = 'generate';
    await generateDesign(dir, cfg(), { lang: 'en' });
    process.env.FAKE_AGENT = 'regenerate';
    const before = new DesignStore(dir).history().length;
    const r = await generateDesign(dir, cfg(), { lang: 'en', note: 'regenerate', decisions: ['{"question":"Hold how long?","answer":"10 minutes"}'] });
    expect(r.ok).toBe(true);
    const h = new DesignStore(dir).history();
    expect(h.length).toBe(before + 1);
    expect(h.at(-1)!.note).toBe('regenerate');
    expect(readFileSync(join(dir, 'design.md'), 'utf8')).toContain('version two');
    // The comment the first run left is kept.
    expect(readFileSync(join(dir, 'design.md'), 'utf8')).toContain('how many seats can one group hold?');
    expect(readFileSync(record, 'utf8')).toContain('10 minutes');
  });
});

test('the generate prompt carries the block formats itself: the agent cannot read another skill', async () => {
  process.env.FAKE_AGENT = 'generate';
  await generateDesign(dir, cfg(), { lang: 'en' });
  const prompt = readFileSync(record, 'utf8');
  expect(prompt).toContain('```flow id=<id>');
  expect(prompt).toContain('```erd id=<id>');
  expect(prompt).toContain('`target` is the closest element');
  expect(prompt).toContain("[note: 'from: <path>']");
  expect(prompt).not.toContain('skills/design-import/SKILL.md');
});

const UP = 'https://acme.atlassian.net/wiki/spaces/X/pages/2/Payments';
const SENTENCE = 'Its API is given: use its endpoints and fields as they are, name them under "Depends on", and leave a "To confirm" comment where this part needs something it does not offer';

test('the prompt carries each design reference as upstream/<n>-<name>.md and says its API is given', async () => {
  addRef(dir, { url: UP, kind: 'page', role: 'design' });
  const html = `<html>${sourceMacro('payments-api', 4, '# Payments\n\nPOST /charge\n', 'en')}</html>`;
  const source = saveSource(dir, 'confluence-2-v4.html', Buffer.from(html));
  setSeen(dir, UP, { version: 4, source, design: 4 });
  addRef(dir, { url: 'https://acme.atlassian.net/wiki/spaces/X/pages/3/Later', kind: 'page', role: 'design' });
  process.env.FAKE_AGENT = 'generate';
  const r = await generateDesign(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(true);
  const prompt = readFileSync(record, 'utf8');
  expect(prompt).toMatch(/<upstream-[0-9a-f]+>\nupstream\/1-payments-api\.md\n<\/upstream-/);
  expect(prompt).toContain('Design https://acme.atlassian.net/wiki/spaces/X/pages/3/Later');
  expect(prompt.split(SENTENCE).length).toBe(2);
});

test('without a design reference the prompt has no upstream block', async () => {
  process.env.FAKE_AGENT = 'generate';
  await generateDesign(dir, cfg(), { lang: 'en' });
  expect(readFileSync(record, 'utf8')).not.toMatch(/<upstream-[0-9a-f]+>/);
});

test('generate names at most 20 files it did not read, then how many more', async () => {
  process.env.FAKE_AGENT = 'generate';
  mkdirSync(join(dir, 'files'), { recursive: true });
  for (let i = 1; i <= 23; i++) writeFileSync(join(dir, `files/p${String(i).padStart(2, '0')}.png`), 'x');
  const r = await generateDesign(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(true);
  const prompt = readFileSync(record, 'utf8');
  expect(prompt).toContain('files/p20.png (not read');
  expect(prompt).not.toContain('p21.png');
  expect(prompt).toContain('and 3 more');
});

test('a design reference not read yet is named in one line: it goes by address only', async () => {
  const LATER = 'https://acme.atlassian.net/wiki/spaces/X/pages/3/Later';
  addRef(dir, { url: LATER, kind: 'page', role: 'design' });
  process.env.FAKE_AGENT = 'generate';
  const lines: string[] = [];
  const r = await generateDesign(dir, cfg(), { lang: 'en', onLine: l => lines.push(l) });
  expect(r.ok).toBe(true);
  expect(lines.filter(l => l.includes(LATER))).toHaveLength(1);
  expect(lines.find(l => l.includes(LATER))).toMatch(/address only/);
});
