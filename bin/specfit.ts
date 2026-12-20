#!/usr/bin/env bun
// Designs are folders in ~/Specfit, in SPECFIT_HOME or, with --here, in ./design
// (src/home.ts).
// specfit [name]: opens that design in the browser, or with no name the home page that
// lists them all. A missing design.md is created from a one-line template. A Specfit
// already running for the same folder is reused, not started twice; so is any other that
// has the design open (one server per design: src/round-lock.ts).
// The process ends on Ctrl-C / SIGTERM, through process.exit.
// specfit export [name]: writes the exports to the design's export/ and prints
// their paths.
// specfit import <file> [--name n]: imports a .md or .html document as a design
// (src/importer.ts): the converted text, then the agent's blocks. <file> may be the address
// of a Confluence Cloud page (src/confluence.ts).
// specfit link <name> [path [--branch B] | --remove path]: links a design to repos and branches on
// this machine, read-only (src/link.ts); with no path, lists them. Never starts the server.
// specfit delete <name>: moves a design's folder to <home>/.trash (src/designs.ts).
// specfit skills install [--claude|--codex] [--force]: copies skills/* into the
// agent's skills folder (src/skills-install.ts) and prints what it did.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { outsideWarning } from '../src/agent.ts';
import { isUrl, readPage, type Page } from '../src/confluence.ts';
import { exportedDesign, importStage, prepareImport, readSourceFile, seenOf, versioned, type ImportResult, type Prepared } from '../src/importer.ts';
import { EXPORT_KINDS, isExportKind, writeExports, type ExportKind } from '../src/export/index.ts';
import { moveNestedDetailed, trashDesign, TrashError } from '../src/designs.ts';
import { ignoreChatLogs } from '../src/chat.ts';
import { addLink, expandTilde, linkedPath, LinkError, readLinksDetailed, removeLinks, resolveLink, type Link } from '../src/link.ts';
import { designHome, isDesignName, NAME_RULE, realPath, tildePath } from '../src/home.ts';
import { DEFAULT_PORT, DesignOpenError, PORT_TRIES, startServer, type SpecfitServer } from '../src/server.ts';
import { liveHolder, lockMessage, releaseHeldLocks, SERVER_LOCK, takeRoundLock, type LockHolder } from '../src/round-lock.ts';
import { DesignStore } from '../src/store.ts';
import { readRefs, referencesMarkdown, refKind, withReferences } from '../src/refs.ts';
import { installSkills, skillsDir, SkillsInstallError, type SkillsAgent } from '../src/skills-install.ts';

const USAGE = `usage: specfit [name] [--here] [--port N] [--no-open]
       specfit export [name] [--here] [--kind K]... [--delta] [--comments]
       specfit import <file or Confluence page address> [--prd] [--here] [--name N] [--force] [--repo PATH [--branch B]]...
       specfit link <name> [PATH [--branch B] | --remove PATH [--branch B]] [--here]
       specfit delete <name> [--here]
       specfit skills install [--claude|--codex] [--force]

Designs live in ~/Specfit, one folder each: ~/Specfit/<name>/design.md. Set SPECFIT_HOME to
keep them in another folder; --here uses design/ in the current folder instead.

  specfit <name>   open the design <name>, creating it if missing
  specfit          open the home page: every design, New and Import
  specfit export   write the design's export/: ${EXPORT_KINDS.join(', ')} (all by default);
                   --delta adds handoff-delta.md, the changes since the last handoff;
                   --comments adds design-with-comments.md
  specfit import   turn a .md or .html document into a design: the text as is, then the
                   agent adds the flow, sequence, ER and API and marks what it could not
                   tell as "To confirm". The name is --name, else the document's first heading.
                   --force replaces an existing design that has blocks or open comments.
                   --repo links the design to that repo first (see specfit link); give it
                   once per repo, each --branch after the --repo it belongs to.
                   --prd: the document is a PRD, not yet a design. It is kept as a reference,
                   and the design starts empty: open it to pick your part, and the agent
                   writes the design for that part.
                   A page of a Confluence Cloud site can be given by its address, in quotes:
                   one that needs a login is read in your Chrome, through Claude in Chrome.
  specfit link     link a design to git repos on this machine, each with a branch (the one
                   checked out, or --branch): import then reads the schema, migrations and
                   routes of each branch's latest commit, derives the ER and API, and marks
                   what it derived. Read-only: nothing is written in a repo, whatever is checked
                   out (at most 40 files and 400 KB in all, secret-looking paths skipped).
                   The links are kept in <design>/.local.json, on this machine: never exported.
                   specfit link <name> lists them; --remove PATH drops them (one branch with --branch).
  specfit delete   delete a design: its folder is moved to .trash in the designs folder, where
                   it can be found again. Not while an agent works on it, or another Specfit
                   has it open.
  specfit skills install
                   copy the design-apply, design-chat and design-import skills into Claude
                   Code's skills folder (--claude, the default: ~/.claude/skills) or Codex's
                   (--codex: ~/.codex/skills). A different skill already there is kept unless
                   --force; links inside the skills folder are never followed.`;

/** The repo path and branch a person typed: ~ and relative paths written out, then checked. */
function linkArg(given: string, branch?: string): Link {
  try {
    return resolveLink(resolve(expandTilde(given)), branch);
  } catch (e) {
    if (e instanceof LinkError) die(e.message);
    throw e;
  }
}

/** Keeps `.local.json` out of git before it is first written (see ignoreChatLogs). */
function ignoreLocal(home: string): void {
  try {
    ignoreChatLogs(home);
  } catch (e) {
    console.error(`specfit: could not write ${join(home, '.gitignore')}:`, e);
  }
}

function linkCommand(argv: string[]): never {
  let name: string | undefined;
  let path: string | undefined;
  let branch: string | undefined;
  let remove = false;
  let here = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--remove') remove = true;
    else if (a === '--here') here = true;
    else if (a === '--branch') {
      branch = argv[++i];
      if (!branch) die('--branch needs a branch name');
    } else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a.normalize('NFC');
    else if (path === undefined) path = a;
    else die(`one repo at a time\n\n${USAGE}`);
  }
  if (name === undefined) die(`which design?\n\n${USAGE}`);
  if (remove && path === undefined) die('--remove needs the path to drop');
  if (path === undefined && branch !== undefined) die('--branch goes with a path');
  if (!isDesignName(name)) die(`"${name}" is not a design name: ${NAME_RULE}`);
  const home = homeFor(here);
  refuseUnmoved(migrate(home, here), name); // a design still in design/<name> comes up first
  const dir = join(home, name);
  if (!existsSync(join(dir, 'design.md'))) die(`no design called ${name} in ${tildePath(home)}`);
  if (path === undefined) {
    const { links, problem } = readLinksDetailed(dir);
    if (problem) console.error(`The link file .local.json cannot be read as it is (${problem}).`);
    console.log(links.length ? links.map(l => `${linkedPath(l)}  ${l.branch}`).join('\n') : `${name} is not linked to a repo.`);
    process.exit(0);
  }
  if (liveHolder(dir)) die(`a round is running in ${name}; link or unlink when it ends`);
  if (remove) {
    const n = removeLinks(dir, resolve(expandTilde(path)), branch);
    console.log(n ? `Removed ${n} link${n === 1 ? '' : 's'} from ${name}.` : `${name} had no such link.`);
  } else {
    const link = linkArg(path, branch);
    ignoreLocal(home);
    console.log(addLink(dir, link) ? `${name} is linked to ${linkedPath(link)} on ${link.branch} (read only).` : `${name} was already linked to ${linkedPath(link)} on ${link.branch}.`);
  }
  // design.md's References section lists the repos too.
  const store = new DesignStore(dir);
  const cur = store.read();
  const next = withReferences(cur.md, referencesMarkdown(readRefs(dir), readLinksDetailed(dir).links));
  if (next !== cur.md) store.writeMd(next, 'references', { expectHash: cur.hash });
  process.exit(0);
}

function deleteCommand(argv: string[]): never {
  let name: string | undefined;
  let here = false;
  for (const a of argv) {
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--here') here = true;
    else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a.normalize('NFC');
    else die(`one design at a time\n\n${USAGE}`);
  }
  if (name === undefined) die(`delete needs the name of a design\n\n${USAGE}`);
  try {
    console.log(`Deleted ${name}: moved to ${tildePath(trashDesign(homeFor(here), name))}`);
    process.exit(0);
  } catch (e) {
    if (e instanceof TrashError) die(e.message);
    throw e;
  }
}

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
  let here = false;
  let prd = false;
  /** Each --repo, with the --branch that follows it. */
  const repos: { repo: string; branch?: string }[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--repo') {
      const repo = argv[++i];
      if (!repo) die('--repo needs the path of a git repo');
      repos.push({ repo });
    } else if (a === '--branch') {
      const branch = argv[++i];
      if (!branch) die('--branch needs a branch name');
      const last = repos.at(-1);
      if (!last) die('--branch goes with the --repo before it');
      if (last.branch !== undefined) die(`--repo ${last.repo} has a --branch already`);
      last.branch = branch;
    } else if (a === '--prd') prd = true;
    else if (a === '--name') {
      name = argv[++i]?.normalize('NFC');
      if (!name) die('--name needs a design name');
    } else if (a === '--force') force = true;
    else if (a === '--here') here = true;
    else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (file === undefined) file = a;
    else die(`one file at a time\n\n${USAGE}`);
  }
  if (!file) die(`which file?\n\n${USAGE}`);
  const home = homeFor(here);
  refuseUnmoved(migrate(home, here), name);
  const links = repos.map(r => linkArg(r.repo, r.branch)); // before anything is made
  const flag = here ? ' --here' : '';
  const t0 = performance.now();
  let prep: Prepared;
  let page: Page | null = null;
  let asIs: ReturnType<typeof exportedDesign> = null;
  try {
    if (isUrl(file)) page = await readPage(file, l => console.error(l));
    let input = page?.input ?? readSourceFile(resolve(file));
    // A page exported from Specfit is its design.md, imported as it is: no PRD question, no agent stage.
    asIs = exportedDesign(input);
    // A page is kept as the version read, and followed from it, as a check keeps one.
    if (page?.version != null) input = { ...input, filename: versioned(input.filename, page.version) };
    const role = refKind(file) !== 'page' ? undefined : asIs ? ('design' as const) : prd ? ('prd' as const) : undefined;
    const seen = page && refKind(file) === 'page' ? seenOf(page.version, asIs) : {};
    const refs = page ? [{ url: file, kind: refKind(file), ...(role ? { role } : {}), ...seen }] : [];
    if (links.length) ignoreLocal(home);
    prep = prepareImport(input, { home, name, force, kind: prd && !asIs ? 'prd' : 'design', refs, links, ...(asIs ? { md: asIs.md } : {}) });
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  const where = tildePath(join(prep.dir, 'design.md'));
  for (const link of links) console.log(`Linked ${prep.name} to ${linkedPath(link)} on ${link.branch} (read only).`);
  if (page?.images) console.log(`${page.images} picture${page.images === 1 ? ' was' : 's were'} not imported; the text keeps the name and link of each.`);
  if (page?.macros.length) console.log(`Not imported, as Confluence gives no text for them: ${page.macros.join(', ')}.`);
  console.log(`Converted ${page ? `"${page.title}"` : basename(file)} into ${where} (v${prep.version}); the original is in ${tildePath(join(prep.dir, prep.source))}.`);
  if (prep.prd) {
    console.log(`Kept as a PRD: design.md has its title and references for now. Open the design to pick your part of it, and the agent writes the design for that part: specfit ${prep.name}${flag}`);
    process.exit(0);
  }
  if (asIs) {
    console.log(`A Specfit design (${asIs.name}, version ${asIs.version}): its design.md is imported as it is. Open it with: specfit ${prep.name}${flag}`);
    process.exit(0);
  }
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
    die(`the agent stage did not finish (${res.reason}): ${res.detail}\nThe converted text is kept in ${where} (v${res.version}). To try again: specfit import ${page ? `'${file.replace(/'/g, '%27')}'` : file} --name ${prep.name}${flag}`);
  }
  console.log(`${where} v${res.version}: ${res.blocks.length} blocks, ${res.pending} to confirm, in ${secs} s.`);
  for (const e of res.errors) console.log(`  a block does not parse: ${e}`);
  if (res.outside.length) console.error(`specfit: ${outsideWarning(prep.dir, res.outside)}`);
  console.log(`Open it with: specfit ${prep.name}${flag}`);
  process.exit(0);
}

function exportArgs(argv: string[]) {
  let name: string | undefined;
  const kinds: ExportKind[] = [];
  let delta = false;
  let comments = false;
  let here = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--delta') delta = true;
    else if (a === '--comments') comments = true;
    else if (a === '--here') here = true;
    else if (a === '--kind') {
      const k = argv[++i] ?? '';
      if (!isExportKind(k)) die(`--kind takes one of ${EXPORT_KINDS.join(', ')}`);
      kinds.push(k);
    } else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a.normalize('NFC');
    else die(`one design at a time\n\n${USAGE}`);
  }
  return { name, kinds: kinds.length ? kinds : [...EXPORT_KINDS], delta, comments, here };
}

function args(argv: string[]) {
  let name: string | undefined;
  let port = DEFAULT_PORT;
  let open = true;
  let here = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--no-open') open = false;
    else if (a === '--here') here = true;
    else if (a === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 0 || port > 65535) die('--port needs a port number');
    } else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a.normalize('NFC');
    else die(`one design at a time\n\n${USAGE}`);
  }
  return { name, port, open, here };
}

function die(msg: string): never {
  console.error(`specfit: ${msg}`);
  process.exit(1);
}

const homeFor = (here: boolean) => designHome({ here, cwd: process.cwd(), env: process.env });

/**
 * Designs an older build kept in <home>/design/<name> come up one level: before anything looks a design
 * up or makes one, or a new empty design would take the name and hide the real one. Says what it left
 * and why; not with --here. Returns the ones left.
 */
function migrate(home: string, here: boolean): ReturnType<typeof moveNestedDetailed>['skipped'] {
  if (here) return [];
  let r: ReturnType<typeof moveNestedDetailed>;
  try {
    r = moveNestedDetailed(home);
  } catch (e) {
    die(`cannot read ${tildePath(join(home, 'design'))}: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const n of r.moved) console.error(`Moved design/${n} to ${tildePath(join(home, n))}`);
  for (const k of r.skipped) {
    const from = tildePath(join(home, 'design', k.name));
    console.error(
      k.reason === 'taken'
        ? `Left ${from} where it is: ${tildePath(join(home, k.name))} already exists, and that is the one specfit opens. Merge or remove one of them.`
        : k.reason === 'running'
          ? `Left ${from} where it is: a round is running in it. Stop the older Specfit, then run specfit again.`
          : k.reason === 'open'
            ? `Left ${from} where it is: a Specfit has it open (${k.detail}). Stop that Specfit, then run specfit again.`
            : `Left ${from} where it is: it could not be moved (${k.detail}). Fix that, then run specfit again.`,
    );
  }
  if (r.settings === 'moved') console.error(`Moved design/specfit.json to ${tildePath(join(home, 'specfit.json'))}`);
  if (r.settings === 'kept') console.error(`Left ${tildePath(join(home, 'design', 'specfit.json'))} where it is: ${tildePath(join(home, 'specfit.json'))} exists, so the settings in the old file no longer apply.`);
  return r.skipped;
}

/** A design that could not be moved (a round runs in it, a Specfit has it open, or the move failed) is not there to open, and must not be made empty. */
function refuseUnmoved(skipped: { name: string; reason: string; detail?: string }[], name: string | undefined): void {
  const k = name === undefined ? undefined : skipped.find(s => s.name === name && s.reason !== 'taken');
  if (k) {
    die(
      k.reason === 'running'
        ? `${name} is still in design/${name}, where a round is running. Stop the older Specfit, then run specfit again.`
        : k.reason === 'open'
          ? `${name} is still in design/${name}, and a Specfit has it open (${k.detail}). Stop that Specfit, then run specfit again.`
          : `${name} is still in design/${name}: it could not be moved up (${k.detail}). Fix that, then run specfit again.`,
    );
  }
}

function designs(home: string): string[] {
  if (!existsSync(home)) return [];
  return readdirSync(home, { withFileTypes: true })
    .filter(d => d.isDirectory() && isDesignName(d.name) && existsSync(join(home, d.name, 'design.md')))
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
if (argv[0] === 'link') linkCommand(argv.slice(1));
if (argv[0] === 'skills') skillsCommand(argv.slice(1));
if (argv[0] === 'delete') deleteCommand(argv.slice(1));
const exporting = argv[0] === 'export';
const opts = exporting ? { ...args([]), ...exportArgs(argv.slice(1)) } : { ...args(argv), kinds: [], delta: false, comments: false };
const home = homeFor(opts.here);
const flag = opts.here ? ' --here' : '';
let name = opts.name;
refuseUnmoved(migrate(home, opts.here), name);
if (name === undefined && exporting) {
  const all = designs(home);
  if (!all.length) die(`no design in ${tildePath(home)} yet. Start one with: specfit <name>${flag}`);
  if (all.length > 1) {
    console.log(`Designs in ${tildePath(home)}:\n${all.map(n => `  ${n}`).join('\n')}\n\nExport one with: specfit export <name>${flag}`);
    process.exit(0);
  }
  name = all[0]!;
}
if (name !== undefined && !isDesignName(name)) die(`"${name}" is not a design name: ${NAME_RULE}`);

if (exporting) {
  const dir = join(home, name!);
  const mdPath = join(dir, 'design.md');
  if (!existsSync(mdPath)) die(`no ${tildePath(mdPath)}`);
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
  for (const p of paths) console.log(p);
  process.exit(0);
}

/** The address of a Specfit already serving this folder, from the first port on; null when there is none. */
async function running(first: number): Promise<string | null> {
  if (first === 0) return null;
  const mine = realPath(home);
  const ports = Array.from({ length: Math.max(0, Math.min(PORT_TRIES, 65536 - first)) }, (_, i) => first + i);
  const found = await Promise.all(
    ports.map(async p => {
      try {
        const r = await fetch(`http://127.0.0.1:${p}/api/ping`, { signal: AbortSignal.timeout(1000) });
        const j = (await r.json()) as { app?: string; home?: string };
        return j.app === 'specfit' && j.home === mine ? p : null;
      } catch {
        return null; // nothing there, or not Specfit
      }
    }),
  );
  const lowest = found.find(p => p !== null);
  return lowest === undefined || lowest === null ? null : `http://127.0.0.1:${lowest}/`;
}

/** Another Specfit (of another folder, or past the ports looked at) has this design open: its page, not a second server over the same files. */
function openRunning(design: string, h: LockHolder): never {
  if (!h.url) die(`another Specfit has ${tildePath(join(home, design))} open ${lockMessage(join(home, design), h, SERVER_LOCK)}`);
  console.log(`Specfit: ${design} is already open at ${h.url} (pid ${h.pid})`);
  if (opts.open) openBrowser(h.url);
  process.exit(0);
}

const base = await running(opts.port);
if (name !== undefined) {
  const holder = base ? null : liveHolder(join(home, name), SERVER_LOCK);
  if (holder) openRunning(name, holder);
  const mdPath = join(home, name, 'design.md');
  if (!existsSync(mdPath)) {
    if (!opts.here && existsSync(join('design', name, 'design.md'))) die(`there is no ${name} in ${tildePath(home)}, but there is one in ./design. Open it with: specfit ${name} --here`);
    mkdirSync(join(home, name), { recursive: true });
    writeFileSync(mdPath, `# ${name}\n`);
    console.log(`Created ${tildePath(mdPath)}`);
  }
}
if (base) {
  const url = name === undefined ? base : `${base}d/${encodeURIComponent(name)}/`;
  console.log(`Specfit is already running for ${tildePath(home)}: ${url}`);
  if (opts.open) openBrowser(url);
  process.exit(0);
}

// Every exit lets go of the open designs (their .server.lock), a second Ctrl-C included.
process.on('exit', releaseHeldLocks);
let server: SpecfitServer;
try {
  server = startServer({ home, name, port: opts.port, here: opts.here });
} catch (e) {
  if (e instanceof DesignOpenError) openRunning(e.design, e.holder); // another took it just now
  throw e;
}
console.log(`Specfit: ${name ?? tildePath(home)} at ${server.url}  (Ctrl-C to stop)`);
if (opts.open) openBrowser(server.url);

// `on`, not `once`: after a round, src/agent.ts's cleanup re-raises the signal when no
// other listener is left, which would end the process before the server stops. A
// second signal while stopping ends it at once.
let stopping = false;
const shutdown = async () => {
  if (stopping) process.exit(1);
  stopping = true;
  await server.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
