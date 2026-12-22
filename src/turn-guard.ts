// What a Chat or Discuss turn on the SDK (src/sdk.ts) may not change behind Specfit's back: the design's
// folder (design.md, files/, .local.json, its specfit.json and the rest) and the designs folder's
// specfit.json. Shell commands run in the OS sandbox, which may not write the designs folder; this check
// is behind it, for whatever gets past it. The files are marked when a turn starts (a hand edit of
// design.md since the last version first becomes its own version), and when the turn ends, after the
// agent's process has stopped, whatever changed that Specfit did not write itself (the store, an upload,
// a move, a link; see recordWrite and recordGone in src/store.ts) is put back. While the turn runs, the
// store does not take a foreign change to design.md for a manual edit (holdForeign): it goes on from the
// last version, and a write of its own over that change is named here too. Nothing is deleted: what the
// agent wrote goes to `<design>/.trash/turn-<date>/`, named by its path from the designs folder. A file
// too large to keep a copy of cannot be put back, and is named as lost.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, readlink, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { stamp, TRASH } from './designs.ts';
import { ROUND_LOCK, SERVER_LOCK } from './round-lock.ts';
import { DesignStore, foreignSince, storeRemoved, storeWrote, takeAside } from './store.ts';

/** A copy is kept of each file up to this size, and of no more than this much in all. */
const KEEP_FILE = 2 * 1024 * 1024;
const KEEP_ALL = 32 * 1024 * 1024;
/** Not the design's own: a round's working dir, what was moved aside, and the locks. */
const SKIP = new Set(['.apply', TRASH]);
const LOCK = new RegExp(`^(?:${[ROUND_LOCK, SERVER_LOCK].map(l => l.replace(/\./g, '\\.')).join('|')})(?:\\.|$)`);

interface Mark {
  link?: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  bytes?: Buffer;
}

export interface TurnMarks {
  design: string;
  home: string;
  files: Map<string, Mark>;
  /** When the turn started (epoch ms): Specfit's writes over the agent's text since then are named too. */
  since: number;
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const lstatOrNull = (p: string) => lstat(p).catch(() => null);

async function mark(p: string, budget: { left: number }): Promise<Mark | null> {
  const st = await lstatOrNull(p);
  if (!st || !(st.isFile() || st.isSymbolicLink())) return null;
  const m: Mark = { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
  if (st.isSymbolicLink()) m.link = await readlink(p);
  else if (st.size <= KEEP_FILE && st.size <= budget.left) {
    m.bytes = await readFile(p);
    budget.left -= st.size;
  }
  return m;
}

/** Files first, then folders, so the design's own text is kept before what is deep in files/. */
async function walk(dir: string, top: boolean, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const keep = entries.filter(e => !(top && (SKIP.has(e.name) || LOCK.test(e.name))));
  for (const e of keep) if (!e.isDirectory()) out.push(join(dir, e.name));
  for (const e of keep) if (e.isDirectory()) await walk(join(dir, e.name), false, out);
}

async function paths(design: string, home: string): Promise<string[]> {
  const out = [join(home, 'specfit.json')];
  await walk(design, true, out);
  return out;
}

/**
 * The marks of the design's files and of `<home>/specfit.json`, as a turn starts. A hand edit of design.md
 * made since the last version (between turns) is the person's: it becomes its version first, so the turn
 * starts from it and a store held during the turn goes on from it.
 */
export async function markTurn(design: string, home: string): Promise<TurnMarks> {
  const d = resolve(design);
  const h = resolve(home);
  if (existsSync(join(d, 'design.md'))) new DesignStore(d).read();
  const since = Date.now();
  const budget = { left: KEEP_ALL };
  const files = new Map<string, Mark>();
  for (const p of await paths(d, h)) {
    const m = await mark(p, budget);
    if (m) files.set(p, m);
  }
  return { design: d, home: h, files, since };
}

const same = (a: Mark, b: Mark) => a.link === b.link && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;

/**
 * What changed since the marks and was not Specfit's own write (`revert`), and what Specfit wrote over
 * someone else's text since the turn started (`overwritten`: what is there now is Specfit's, and stays).
 */
async function foreign(m: TurnMarks): Promise<{ revert: string[]; overwritten: string[] }> {
  const now = new Set<string>();
  for (const p of await paths(m.design, m.home)) if (await lstatOrNull(p)) now.add(p);
  const revert: string[] = [];
  const overwritten: string[] = [];
  for (const p of new Set([...m.files.keys(), ...now])) {
    const a = m.files.get(p);
    const b = now.has(p) ? await mark(p, { left: 0 }) : null;
    // Specfit wrote over content that arrived after the mark (its first write after a restart over the marked content is not one).
    const over = foreignSince(p, a ? a.ctimeMs + 0.001 : m.since);
    if (a && b && same(a, b)) continue;
    if (b && !b.link) {
      const bytes = await readFile(p);
      if (a?.bytes?.equals(bytes)) continue;
      if (storeWrote(p, sha(bytes))) {
        if (over) overwritten.push(p);
        continue;
      }
    }
    if (!b && (!a || storeRemoved(p))) continue;
    revert.push(p);
  }
  return { revert: revert.sort(), overwritten: overwritten.sort() };
}

/**
 * Puts back what changed during the turn that Specfit did not write: the agent's version goes to the trash,
 * the one from before comes back. `undone` and `lost` are paths from the designs folder; `trash` is where
 * the agent's versions went, from there too (empty when nothing was moved). A file Specfit wrote over the
 * agent's text meanwhile keeps Specfit's: it is named in `undone`, and nothing is moved.
 */
export async function undoTurn(m: TurnMarks): Promise<{ undone: string[]; lost: string[]; trash: string }> {
  const { revert, overwritten } = await foreign(m);
  const undone = [...new Set([...revert, ...overwritten])].sort().map(p => relative(m.home, p));
  // What Specfit wrote over during the turn was copied aside first (src/store.ts): that is where it is.
  const kept = takeAside(m.design);
  const keptAt = kept.length ? relative(m.home, dirname(dirname(kept[0]!))) : '';
  if (!revert.length) return { undone, lost: [], trash: keptAt };
  let bin = join(m.design, TRASH, `turn-${stamp(new Date())}`);
  for (let n = 2; existsSync(bin); n++) bin = join(m.design, TRASH, `turn-${stamp(new Date())}-${n}`);
  let moved = false;
  const lost: string[] = [];
  for (const p of revert) {
    const rel = relative(m.home, p);
    if (await lstatOrNull(p)) {
      await mkdir(dirname(join(bin, rel)), { recursive: true });
      await rename(p, join(bin, rel));
      moved = true;
    }
    const a = m.files.get(p);
    if (!a) continue;
    await mkdir(dirname(p), { recursive: true });
    if (a.link !== undefined) await symlink(a.link, p);
    else if (a.bytes) await writeFile(p, a.bytes);
    else lost.push(rel);
  }
  return { undone, lost, trash: [moved ? relative(m.home, bin) : '', keptAt].filter((x, i, all) => x && all.indexOf(x) === i).join('/ and ') };
}

/** What the person is told when a turn changed them: the turn fails with it. */
export function undoneText(r: { undone: string[]; lost: string[]; trash: string }): string {
  return [
    `the agent changed ${r.undone.join(', ')} outside its Specfit tools; undone: what was there before is back, or what Specfit wrote since`,
    r.trash ? `, what it wrote moved to ${r.trash}/` : '',
    r.lost.length ? `; too large to have been kept, so not put back: ${r.lost.join(', ')}` : '',
  ].join('');
}
