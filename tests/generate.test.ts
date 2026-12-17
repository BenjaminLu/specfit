// The design written for the captain's part of a PRD (src/generate.ts, skill design-generate).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig } from '../src/agent.ts';
import { generateDesign } from '../src/generate.ts';
import { prepareImport } from '../src/importer.ts';
import { readPrd, writePrd } from '../src/prd.ts';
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
    { home, name: 'g', kind: 'prd', refs: [{ url: PRD, kind: 'page', prd: true }] },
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

test('the agent touching the References section breaks the contract: nothing written', async () => {
  process.env.FAKE_AGENT = 'generate-break-refs';
  const before = readFileSync(join(dir, 'design.md'), 'utf8');
  const r = await generateDesign(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(false);
  expect((r as { detail: string }).detail).toContain('References section');
  expect(readPrd(dir)!.generated).toBeNull();
  expect(readFileSync(join(dir, 'design.md'), 'utf8')).toBe(before);
});

test('decisions from Discuss go in the prompt, as data', async () => {
  process.env.FAKE_AGENT = 'generate';
  await generateDesign(dir, cfg(), { lang: 'en', decisions: ['{"question":"Hold seats how long?","answer":"10 minutes"}'] });
  expect(readFileSync(record, 'utf8')).toMatch(/<decisions-[0-9a-f]+>\n\{"question":"Hold seats how long\?","answer":"10 minutes"\}\n<\/decisions-/);
});
