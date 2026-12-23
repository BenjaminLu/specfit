// An import or a generated design with a part that cannot be drawn goes back to the agent once, in the same round (src/agent.ts).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig } from '../src/agent.ts';
import { generateDesign } from '../src/generate.ts';
import { importInput, prepareImport } from '../src/importer.ts';
import { readPrd, writePrd } from '../src/prd.ts';
import { DesignStore } from '../src/store.ts';

const cfg: AgentConfig = { agent: { command: [process.execPath, join(import.meta.dir, 'fake-agent.ts')], loginHint: 'fake login' }, lang: 'en' };
let home: string;
let record: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'specfit-mend-'));
  record = join(home, 'mend.txt');
  process.env.FAKE_AGENT = 'mermaid-erd';
  process.env.FAKE_MEND_RECORD = record;
});
afterEach(() => {
  for (const k of ['FAKE_AGENT', 'FAKE_MEND', 'FAKE_MEND_RECORD']) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

const runs = {
  import: () => importInput({ filename: 'doc.md', bytes: Buffer.from('# Doc\n\nText.\n') }, { home, name: 'd', config: cfg, repo: false }),
  generate: () => {
    const { dir } = prepareImport({ filename: 'prd.md', bytes: Buffer.from('# Doc\n\nText.\n') }, { home, name: 'd', kind: 'prd' });
    writePrd(dir, { ...readPrd(dir)!, pieces: [{ id: 'a', title: 'A', summary: 'All' }], scope: { picked: ['a'], note: '' } });
    return generateDesign(dir, cfg, { lang: 'en' });
  },
};

describe.each(['import', 'generate'] as const)('%s', kind => {
  test('a block that does not parse is fixed in the same version', async () => {
    process.env.FAKE_MEND = 'fix';
    const r = await runs[kind]();
    expect(r).toMatchObject({ ok: true, errors: [], blocks: ['erd:core'] });
    expect(readFileSync(record, 'utf8')).toContain('"block":"erd:core"');
    const store = new DesignStore(join(home, 'd'));
    expect(store.read().md).toContain('Table a {');
    expect(store.history().length).toBe(2);
  });

  test('a comment on an element of that block does not fail the round once the block is fixed; unfixed, it does', async () => {
    process.env.FAKE_AGENT = 'mermaid-erd-comment';
    process.env.FAKE_MEND = 'fail';
    expect(await runs[kind]()).toMatchObject({ ok: false, reason: 'contract', detail: expect.stringContaining('erd:core#a') });
    rmSync(join(home, 'd'), { recursive: true, force: true });
    process.env.FAKE_MEND = 'fix';
    expect(await runs[kind]()).toMatchObject({ ok: true, errors: [], pending: 1 });
  });

  test.each(['', 'drop', 'fail'])('a fix that does not help (%p) keeps the first result, and the error is reported', async how => {
    process.env.FAKE_MEND = how;
    const r = await runs[kind]();
    expect(r).toMatchObject({ ok: true, blocks: ['erd:core'], errors: [expect.stringContaining('erd:core line 1')] });
    expect(existsSync(record)).toBe(true);
    expect(readFileSync(join(home, 'd/design.md'), 'utf8')).toContain('erDiagram');
  });
});

test('a design that is drawn is not sent back', async () => {
  process.env.FAKE_AGENT = 'import';
  const r = await runs.import();
  expect(r).toMatchObject({ ok: true, errors: [] });
  expect(existsSync(record)).toBe(false);
});
