#!/usr/bin/env bun
// specfit [name]: opens design/<name>/ in the browser. With no name it opens the
// only design, or lists them. A missing design.md is created from a one-line
// template. One server per design: when another Specfit has it open, this one
// prints (and opens) that one's address instead. The process ends on Ctrl-C /
// SIGTERM, through process.exit.
// specfit export [name]: writes the exports to design/<name>/export/ and prints
// their paths.
// specfit import <file> [--name n]: imports a .md or .html document into
// design/<name>/ (src/importer.ts): the converted text, then the agent's blocks.
// specfit skills install [--claude|--codex] [--force]: copies skills/* into the
// agent's skills folder (src/skills-install.ts) and prints what it did.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { outsideWarning } from '../src/agent.ts';
import { importStage, prepareImport, readSourceFile, type ImportResult, type Prepared } from '../src/importer.ts';
import { EXPORT_KINDS, isExportKind, writeExports, type ExportKind } from '../src/export/index.ts';
import { DEFAULT_PORT, isDesignName, startServer } from '../src/server.ts';
import { liveHolder, lockMessage, SERVER_LOCK, takeRoundLock, takeServerLock, type LockHolder } from '../src/round-lock.ts';
import { DesignStore } from '../src/store.ts';
import { installSkills, skillsDir, SkillsInstallError, type SkillsAgent } from '../src/skills-install.ts';

const USAGE = `usage: specfit [name] [--port N] [--no-open]
       specfit export [name] [--kind K]... [--delta] [--comments]
       specfit import <file> [--name N] [--force]
       specfit skills install [--claude|--codex] [--force]

  specfit <name>   open design/<name>/design.md, creating it if missing
  specfit          open the only design, or list them
  specfit export   write design/<name>/export/: ${EXPORT_KINDS.join(', ')} (all by default);
                   --delta adds handoff-delta.md, the changes since the last handoff;
                   --comments adds design-with-comments.md
  specfit import   turn a .md or .html document into design/<name>/design.md: the text as is,
                   then the agent adds the flow, sequence, ER and API and marks what it could
                   not tell as 待確認. The name is --name, else the document's first heading.
                   --force replaces an existing design that has blocks or open comments.
  specfit skills install
                   copy the design-apply, design-chat and design-import skills into Claude
                   Code's skills folder (--claude, the default: ~/.claude/skills) or Codex's
                   (--codex: ~/.codex/skills). A different skill already there is kept unless
                   --force; links inside the skills folder are never followed.`;

function skillsCommand(argv: string[]): never {
  if (argv[0] === '-h' || argv[0] === '--help') {
    console.log(USAGE);
    process.exit(0);
  }
  if (argv[0] !== 'install') die(`skills takes one subcommand, install\n\n${USAGE}`);
  let agent: SkillsAgent | undefined;
  let force = false;
  for (const a of argv.slice(1)) {
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--claude' || a === '--codex') {
      const want = a.slice(2) as SkillsAgent;
      if (agent && agent !== want) die('one agent at a time: --claude or --codex');
      agent = want;
    } else if (a === '--force') force = true;
    else die(`unknown option ${a}\n\n${USAGE}`);
  }
  const target = skillsDir(agent ?? 'claude');
  try {
    const r = installSkills(target, { force, agent: agent ?? 'claude' });
    for (const l of r.report) (r.ok ? console.log : console.error)(l);
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    if (e instanceof SkillsInstallError) die(e.message);
    throw e;
  }
}

async function importCommand(argv: string[]): Promise<never> {
  let file: string | undefined;
  let name: string | undefined;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--name') {
      name = argv[++i]?.normalize('NFC');
      if (!name) die('--name needs a design name');
    } else if (a === '--force') force = true;
    else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (file === undefined) file = a;
    else die(`one file at a time\n\n${USAGE}`);
  }
  if (!file) die(`which file?\n\n${USAGE}`);
  const root = process.cwd();
  const t0 = performance.now();
  let prep: Prepared;
  try {
    prep = prepareImport(readSourceFile(resolve(file)), { root, name, force });
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  const where = `design/${prep.name}/design.md`;
  console.log(`Converted ${basename(file)} into ${where} (v${prep.version}); the original is in design/${prep.name}/${prep.source}.`);
  console.log('The agent is adding the flow, sequence, ER and API…');
  let res: ImportResult;
  try {
    res = await importStage(prep, {
      onRepo: files => {
        if (files.length) console.error(`Read-only copies of repo files given to the agent:\n${files.map(f => `  ${f.slice('repo/'.length)}`).join('\n')}`);
      },
      onLine: l => console.error(`  ${l.length > 200 ? `${l.slice(0, 200)}…` : l}`),
    });
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  const secs = Math.round((performance.now() - t0) / 1000);
  if (!res.ok) {
    die(`the agent stage did not finish (${res.reason}): ${res.detail}\nThe converted text is kept in ${where} (v${res.version}). To try again: specfit import ${file} --name ${prep.name}`);
  }
  console.log(`${where} v${res.version}: ${res.blocks.length} blocks, ${res.pending} 待確認 to confirm, in ${secs} s.`);
  for (const e of res.errors) console.log(`  a block does not parse: ${e}`);
  if (res.outside.length) console.error(`specfit: ${outsideWarning(prep.dir, res.outside)}`);
  console.log(`Open it with: specfit ${prep.name}`);
  process.exit(0);
}

function exportArgs(argv: string[]) {
  let name: string | undefined;
  const kinds: ExportKind[] = [];
  let delta = false;
  let comments = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--delta') delta = true;
    else if (a === '--comments') comments = true;
    else if (a === '--kind') {
      const k = argv[++i] ?? '';
      if (!isExportKind(k)) die(`--kind takes one of ${EXPORT_KINDS.join(', ')}`);
      kinds.push(k);
    } else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a.normalize('NFC');
    else die(`one design at a time\n\n${USAGE}`);
  }
  return { name, kinds: kinds.length ? kinds : [...EXPORT_KINDS], delta, comments };
}

function args(argv: string[]) {
  let name: string | undefined;
  let port = DEFAULT_PORT;
  let open = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--no-open') open = false;
    else if (a === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 0 || port > 65535) die('--port needs a port number');
    } else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a.normalize('NFC');
    else die(`one design at a time\n\n${USAGE}`);
  }
  return { name, port, open };
}

function die(msg: string): never {
  console.error(`specfit: ${msg}`);
  process.exit(1);
}

function designs(designRoot: string): string[] {
  if (!existsSync(designRoot)) return [];
  return readdirSync(designRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && isDesignName(d.name) && existsSync(join(designRoot, d.name, 'design.md')))
    .map(d => d.name)
    .sort();
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

const argv = process.argv.slice(2);
if (argv[0] === 'import') await importCommand(argv.slice(1));
if (argv[0] === 'skills') skillsCommand(argv.slice(1));
const exporting = argv[0] === 'export';
const opts = exporting ? { ...args([]), ...exportArgs(argv.slice(1)) } : { ...args(argv), kinds: [], delta: false, comments: false };
const root = process.cwd();
const designRoot = join(root, 'design');
let name = opts.name;
if (name === undefined) {
  const all = designs(designRoot);
  if (!all.length) die('no design here yet. Start one with: specfit <name>');
  if (all.length > 1) {
    console.log(`Designs in ${designRoot}:\n${all.map(n => `  ${n}`).join('\n')}\n\n${exporting ? 'Export one with: specfit export <name>' : 'Open one with: specfit <name>'}`);
    process.exit(0);
  }
  name = all[0]!;
}
if (!isDesignName(name)) die(`"${name}" is not a design name: use letters, digits, "-", "_" and ".", not starting with "."`);

if (exporting) {
  if (!existsSync(join(designRoot, name, 'design.md'))) die(`no design/${name}/design.md`);
  const dir = join(designRoot, name);
  // A round in another process (the page) would take these files for the agent's and fail.
  const lock = takeRoundLock(dir);
  if (!lock.ok) die(`a round is running; export when it ends ${lock.message}`);
  let paths: string[];
  try {
    paths = writeExports(new DesignStore(dir), opts.kinds, { delta: opts.delta, comments: opts.comments });
  } catch (e) {
    lock.release();
    die(e instanceof Error ? e.message : String(e));
  }
  lock.release();
  for (const p of paths) console.log(relative(root, p));
  process.exit(0);
}

const dir = join(designRoot, name);
/** Another Specfit has this design open: its page, not a second server over the same files. */
function openRunning(h: LockHolder): never {
  if (!h.url) die(`another Specfit has design/${name} open ${lockMessage(dir, h, SERVER_LOCK)}`);
  console.log(`Specfit: ${name} is already open at ${h.url} (pid ${h.pid})`);
  if (opts.open) openBrowser(h.url);
  process.exit(0);
}
const running = existsSync(dir) ? liveHolder(dir, SERVER_LOCK) : null;
if (running) openRunning(running);

const mdPath = join(dir, 'design.md');
if (!existsSync(mdPath)) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(mdPath, `# ${name}\n`);
  console.log(`Created design/${name}/design.md`);
}

const server = startServer({ root, name, port: opts.port });
// One server per design (src/round-lock.ts): two would take each other's writes for the agent's.
const serverLock = takeServerLock(dir, server.url);
if (!serverLock.ok) {
  await server.stop();
  openRunning(serverLock.holder);
}
process.on('exit', () => serverLock.release());
console.log(`Specfit: ${name} at ${server.url}  (Ctrl-C to stop)`);
if (opts.open) openBrowser(server.url);

// `on`, not `once`: after a round, src/agent.ts's cleanup re-raises the signal when no
// other listener is left, which would end the process before the server stops. A
// second signal while stopping ends it at once.
let stopping = false;
const shutdown = async () => {
  if (stopping) process.exit(1);
  stopping = true;
  await server.stop();
  serverLock.release();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
