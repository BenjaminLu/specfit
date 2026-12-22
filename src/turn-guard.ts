// What a Chat or Discuss turn on the SDK (src/sdk.ts) may not change behind Specfit's back: the design's
// folder (design.md, files/, .local.json, its specfit.json and the rest) and the designs folder's
// specfit.json. The agent has a shell, and a command can reach them however it names them; the file
// tools and the Bash hook (src/agent-tools.ts) refuse only what names them. So the files are marked
// when a turn starts, and when it ends whatever changed that Specfit did not write itself (the store,
// an upload, a move, a link; see recordWrite and recordGone in src/store.ts) is put back. Nothing is
// deleted: what the agent wrote goes to `<design>/.trash/turn-<date>/`, named by its path from the
// designs folder. A file too large to keep a copy of cannot be put back, and is named as lost.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { stamp, TRASH } from './designs.ts';
import { ROUND_LOCK, SERVER_LOCK } from './round-lock.ts';
import { storeRemoved, storeWrote } from './store.ts';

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
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function mark(p: string, budget: { left: number }): Mark | null {
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (!st || !(st.isFile() || st.isSymbolicLink())) return null;
  const m: Mark = { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
  if (st.isSymbolicLink()) m.link = readlinkSync(p);
  else if (st.size <= KEEP_FILE && st.size <= budget.left) {
    m.bytes = readFileSync(p);
    budget.left -= st.size;
  }
  return m;
}

/** Files first, then folders, so the design's own text is kept before what is deep in files/. */
function walk(dir: string, top: boolean, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const keep = entries.filter(e => !(top && (SKIP.has(e.name) || LOCK.test(e.name))));
  for (const e of keep) if (!e.isDirectory()) out.push(join(dir, e.name));
  for (const e of keep) if (e.isDirectory()) walk(join(dir, e.name), false, out);
}

function paths(design: string, home: string): string[] {
  const out = [join(home, 'specfit.json')];
  walk(design, true, out);
  return out;
}

/** The marks of the design's files and of `<home>/specfit.json`, as a turn starts. */
export function markTurn(design: string, home: string): TurnMarks {
  const d = resolve(design);
  const h = resolve(home);
  const budget = { left: KEEP_ALL };
  const files = new Map<string, Mark>();
  for (const p of paths(d, h)) {
    const m = mark(p, budget);
    if (m) files.set(p, m);
  }
  return { design: d, home: h, files };
}

const same = (a: Mark, b: Mark) => a.link === b.link && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;

/** What changed since the marks and was not Specfit's own write. */
function foreign(m: TurnMarks): string[] {
  const now = new Set(paths(m.design, m.home).filter(p => lstatSync(p, { throwIfNoEntry: false })));
  const out: string[] = [];
  for (const p of new Set([...m.files.keys(), ...now])) {
    const a = m.files.get(p);
    const b = now.has(p) ? mark(p, { left: 0 }) : null;
    if (a && b && same(a, b)) continue;
    if (b && !b.link) {
      const bytes = readFileSync(p);
      if (a?.bytes?.equals(bytes) || storeWrote(p, sha(bytes))) continue;
    }
    if (!b && (!a || storeRemoved(p))) continue;
    out.push(p);
  }
  return out.sort();
}

/**
 * Puts back what changed during the turn that Specfit did not write: the agent's version goes to the trash,
 * the one from before comes back. `undone` and `lost` are paths from the designs folder; `trash` is where
 * the agent's versions went, from there too (empty when nothing was moved).
 */
export function undoTurn(m: TurnMarks): { undone: string[]; lost: string[]; trash: string } {
  const changed = foreign(m);
  if (!changed.length) return { undone: [], lost: [], trash: '' };
  let bin = join(m.design, TRASH, `turn-${stamp(new Date())}`);
  for (let n = 2; existsSync(bin); n++) bin = join(m.design, TRASH, `turn-${stamp(new Date())}-${n}`);
  let moved = false;
  const lost: string[] = [];
  for (const p of changed) {
    const rel = relative(m.home, p);
    if (lstatSync(p, { throwIfNoEntry: false })) {
      mkdirSync(dirname(join(bin, rel)), { recursive: true });
      renameSync(p, join(bin, rel));
      moved = true;
    }
    const a = m.files.get(p);
    if (!a) continue;
    mkdirSync(dirname(p), { recursive: true });
    if (a.link !== undefined) symlinkSync(a.link, p);
    else if (a.bytes) writeFileSync(p, a.bytes);
    else lost.push(rel);
  }
  return { undone: changed.map(p => relative(m.home, p)), lost, trash: moved ? relative(m.home, bin) : '' };
}

/** What the person is told when a turn changed them: the turn fails with it. */
export function undoneText(r: { undone: string[]; lost: string[]; trash: string }): string {
  return [
    `the agent changed ${r.undone.join(', ')} outside its Specfit tools; put back as it was`,
    r.trash ? `, what it wrote moved to ${r.trash}/` : '',
    r.lost.length ? `; too large to have been kept, so not put back: ${r.lost.join(', ')}` : '',
  ].join('');
}
