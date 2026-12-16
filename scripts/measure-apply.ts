// Measures real apply rounds: the captain's agent CLI (Claude Code, default config)
// applying 1, 2, 2, 3 and 5 comments, each on a fresh temp copy of fixtures/coffee/.
// Spends real agent tokens. Writes docs/measurements/2026-12-16-apply-speed.md (with
// --model, 2026-12-16-apply-speed-<model>.md) and prints the same table.
//
//   bun scripts/measure-apply.ts [--variant effort-low] [--model sonnet]
//
// --variant is repeatable (default: default). --model runs every variant with that
// model (`agent.model`, passed as `--model <id>`); without it, the default config's
// model (opus).

import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyRound, defaultConfig, modelArgs, type AgentConfig } from '../src/agent.ts';
import { checkDoc } from '../src/check.ts';
import { DesignStore, localMinute } from '../src/store.ts';

const repo = join(import.meta.dir, '..');
const arg = (name: string) => process.argv.flatMap((a, i, all) => (a === name ? [all[i + 1]!] : []));
const model = arg('--model').at(-1);
if (model !== undefined && !/^[\w][\w.:/-]*$/.test(model)) throw new Error(`--model needs a model name, got ${model}`);
const out = join(repo, `docs/measurements/2026-12-16-apply-speed${model ? `-${model}` : ''}.md`);

const COMMENTS: [string, string][] = [
  ['sequence:booking#m4', 'Check that seats are left before submitting; return 409 when full'],
  ['erd:core#bookings', 'Record the booking status: pending / confirmed / cancelled'],
  ['flow:user-booking#submit', 'Send the customer a confirmation email after this step'],
  ['openapi:api#getClasses', 'Return 429 when queried too often'],
  ['erd:core#classes', 'Add an updated_at column to this table'],
];
const ROUNDS = [1, 2, 2, 3, 5];
const SEATS = 'GET /classes/{id}/seats';

const VARIANTS: Record<string, { label: string; config: () => AgentConfig }> = {
  default: { label: 'default Claude config', config: () => defaultConfig('claude') },
  'effort-low': {
    label: 'default Claude config plus `--effort low`',
    config: () => {
      const c = defaultConfig('claude');
      const at = c.agent.command.indexOf('--permission-mode');
      c.agent.command.splice(at, 0, '--effort', 'low');
      return c;
    },
  },
};

interface Row {
  n: number;
  comments: number;
  firstByte: number | null;
  firstLine: number | null;
  total: number;
  validation: string;
  outcome: string;
  changed: string;
  seats: string;
  issuesAfter: number;
  dir: string;
}

const sec = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toFixed(1)} s`);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

async function round(n: number, count: number, config: AgentConfig): Promise<Row> {
  const root = mkdtempSync(join(tmpdir(), 'specfit-measure-'));
  const dir = join(root, 'design', 'coffee');
  mkdirSync(dir, { recursive: true });
  cpSync(join(repo, 'fixtures/coffee/design.md'), join(dir, 'design.md'));
  const store = new DesignStore(dir);
  const used = COMMENTS.slice(0, count);
  for (const [target, text] of used) store.addComment([target], text);

  const t0 = performance.now();
  const r = await applyRound(store, config, {
    onLine: l => process.stderr.write(`  #${n} ${((performance.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${l.slice(0, 140)}\n`),
  });
  const doc = store.read().doc;
  const issues = checkDoc(doc);
  const hasM4 = used.some(([t]) => t === 'sequence:booking#m4');
  const mark = { new: '+', mod: '~', del: '-' } as const;
  return {
    n,
    comments: count,
    firstByte: r.timing.firstByteMs,
    firstLine: r.timing.firstLineMs,
    total: r.timing.totalMs,
    validation: r.ok ? 'ok' : `${r.reason}: ${r.detail}`,
    outcome: r.ok ? `${r.resolved.length} applied, ${r.questions.length} asked` : '—',
    changed: r.ok ? [...r.diff].map(([t, k]) => `${mark[k]}${t}`).join(', ') || '(none)' : '—',
    seats: !hasM4 ? '—' : issues.some(i => i.key === SEATS) ? 'no' : 'yes',
    issuesAfter: issues.length,
    dir,
  };
}

function table(rows: Row[]): string {
  const head = '| # | comments | first stdout byte | first readable line | total | validation | outcome | seats issue fixed | issues after | changed targets |';
  const sep = '|---|---|---|---|---|---|---|---|---|---|';
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  return [
    head,
    sep,
    ...rows.map(r => `| ${r.n} | ${r.comments} | ${sec(r.firstByte)} | ${sec(r.firstLine)} | ${sec(r.total)} | ${esc(r.validation)} | ${r.outcome} | ${r.seats} | ${r.issuesAfter} | ${esc(r.changed)} |`),
  ].join('\n');
}

function summary(rows: Row[], label: string): string {
  const totals = rows.map(r => r.total);
  const lines = rows.map(r => r.firstLine).filter((x): x is number => x !== null);
  const passed = rows.filter(r => r.validation === 'ok').length;
  const m4 = rows.filter(r => r.seats !== '—');
  const fixed = m4.filter(r => r.seats === 'yes').length;
  const under30 = rows.filter(r => r.total < 30_000).length;
  return (
    `With the ${label}, ${passed} of ${rows.length} rounds passed validation. ` +
    `A round took ${sec(median(totals))} at the median (range ${sec(Math.min(...totals))} – ${sec(Math.max(...totals))}); ` +
    `${under30} of ${rows.length} finished inside the 30 s target. ` +
    `The first readable progress line arrived after ${lines.length ? sec(median(lines)) : '—'} at the median; ` +
    `the first stdout byte is Claude's startup event and says little about the agent's work. ` +
    `The \`${SEATS}\` inconsistency was resolved in ${fixed} of the ${m4.length} rounds that included the m4 comment.`
  );
}

const variants = arg('--variant');
const chosen = variants.length ? variants : ['default'];
const sections: string[] = [];
for (const v of chosen) {
  const spec = VARIANTS[v];
  if (!spec) throw new Error(`unknown variant ${v}; known: ${Object.keys(VARIANTS).join(', ')}`);
  const config = spec.config();
  if (model) config.agent.model = model;
  const label = `${spec.label}${model ? `, model ${model}` : ''}`;
  const rows: Row[] = [];
  for (const [i, count] of ROUNDS.entries()) {
    process.stderr.write(`round ${i + 1} (${v}): ${count} comment(s)\n`);
    rows.push(await round(i + 1, count, config));
  }
  const t = table(rows);
  console.log(`\n## ${label}\n\n${t}\n\n${summary(rows, label)}\n`);
  for (const r of rows) console.log(`round ${r.n} result: ${r.dir}/design.md`);
  sections.push(
    `## ${label}\n\nCommand: \`${[...config.agent.command, ...modelArgs(config.agent)].join(' ')} <prompt>\`\n\n${t}\n\n${summary(rows, label)}\n`,
  );
}

const doc = `# Apply speed, ${localMinute(new Date()).slice(0, 10)}

Real apply rounds through Claude Code (model: ${model ?? `${defaultConfig('claude').agent.model}, the default config's`}) on fresh copies of \`fixtures/coffee/\`, run by \`bun scripts/measure-apply.ts\`.
Each round with n comments uses the first n of these, in this order:

${COMMENTS.map(([t, c]) => `- \`${t}\`: ${c}`).join('\n')}

Times run from spawning the agent. "Validation" is Specfit's contract check of the agent's edit. "Seats issue fixed" is
whether the fixture's red \`${SEATS}\` inconsistency is gone afterwards (only asked when the m4 comment was in the
round). Changed targets: \`+\` new, \`~\` modified, \`-\` deleted.

${sections.join('\n')}`;
mkdirSync(join(repo, 'docs/measurements'), { recursive: true });
writeFileSync(out, doc);
console.log(`wrote ${out}`);
// Importing the DBML parser keeps Bun alive.
process.exit(0);
