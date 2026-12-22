// The agent proposes the pieces of work in a PRD (src/scope.ts, skill design-scope).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig } from '../src/agent.ts';
import { readPrd, writePrd, type Piece } from '../src/prd.ts';
import { addRef } from '../src/refs.ts';
import { proposeScope, writeWork } from '../src/scope.ts';

const fake = join(import.meta.dir, 'fake-agent.ts');
const cfg = (): AgentConfig => ({ agent: { command: [process.execPath, fake], loginHint: 'fake login' }, lang: 'en' });
let dir: string;
let record: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-scope-'));
  record = join(dir, '..', `${Math.random().toString(36).slice(2)}.prompt`);
  mkdirSync(join(dir, 'source'));
  writeFileSync(join(dir, 'source', 'prd.md'), '# Group booking\n\nThe secret PRD sentence.\n');
  writeFileSync(join(dir, 'design.md'), '# Group booking\n');
  writePrd(dir, { sources: ['source/prd.md'], pieces: null, scope: null, generated: null });
  process.env.FAKE_RECORD = record;
});
afterEach(() => {
  for (const k of ['FAKE_AGENT', 'FAKE_RECORD']) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
  rmSync(record, { force: true });
});

test('the pieces the agent lists are saved and returned', async () => {
  process.env.FAKE_AGENT = 'scope';
  addRef(dir, { url: 'https://acme.atlassian.net/wiki/spaces/X/pages/1/A', kind: 'page', role: 'prd' });
  const r = await proposeScope(dir, cfg(), { lang: 'en' });
  expect(r).toEqual({
    ok: true,
    pieces: [
      { id: 'booking-api', title: 'Booking API', summary: 'Create and cancel group bookings, hold seats' },
      { id: 'seat-data', title: 'Seat & waitlist data', summary: 'Seats, the waitlist and releasing held seats' },
      { id: 'booking-ui', title: 'Booking UI', summary: 'The group booking button and party size' },
    ],
  });
  expect(readPrd(dir)?.pieces).toEqual((r as { pieces: Piece[] }).pieces);
  const prompt = readFileSync(record, 'utf8');
  // The reference is fenced as data; the PRD's text is a file, not quoted.
  expect(prompt).toMatch(/<refs-[0-9a-f]+>\nhttps:\/\/acme\.atlassian\.net\/wiki\/spaces\/X\/pages\/1\/A\n<\/refs-[0-9a-f]+>/);
  expect(prompt).toContain('prd/1-Group-booking.md');
  expect(prompt).not.toContain('The secret PRD sentence.');
});

test('one piece breaks the contract, and nothing is saved', async () => {
  process.env.FAKE_AGENT = 'scope-bad';
  const r = await proposeScope(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(false);
  expect((r as { reason: string }).reason).toBe('contract');
  expect(readPrd(dir)?.pieces).toBeNull();
});

test('the PRD files are in the working folder while the agent runs', async () => {
  process.env.FAKE_AGENT = 'scope-files';
  const r = await proposeScope(dir, cfg(), { lang: 'en' });
  expect(r.ok).toBe(true);
});

test('a working-folder file stays in the folder: no name that leaves it, no write through a link or over a file', () => {
  const work = mkdtempSync(join(tmpdir(), 'specfit-work-'));
  try {
    writeWork(work, 'repo/a/b.md', 'x');
    expect(readFileSync(join(work, 'repo/a/b.md'), 'utf8')).toBe('x');
    expect(() => writeWork(work, '../out.md', 'x')).toThrow('not a working-folder path');
    expect(() => writeWork(work, '/etc/x', 'x')).toThrow('not a working-folder path');
    symlinkSync(tmpdir(), join(work, 'link'));
    expect(() => writeWork(work, 'link/x.md', 'x')).toThrow('not a working-folder path');
    expect(() => writeWork(work, 'repo/a/b.md', 'y')).toThrow();
    expect(readFileSync(join(work, 'repo/a/b.md'), 'utf8')).toBe('x');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
