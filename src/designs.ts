// The designs folder as a list, and the few things done to the folder as a whole:
// reading every design for the home page (read only), making a new one, deleting one (to
// `<home>/.trash`, where it can be found again), and moving up the designs an older build
// kept one level down, in `<home>/design/<name>`.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDesignName, NAME_RULE } from './home.ts';
import { plainTitle } from './model.ts';
import { parseDoc } from './parse/doc.ts';
import { liveHolder, SERVER_LOCK } from './round-lock.ts';

export interface DesignSummary {
  name: string;
  /** The first level-1 heading, else the folder's name. */
  title: string;
  version: number;
  /** When design.md last changed, an ISO time. */
  updated: string;
  openComments: number;
  /** Why this one could not be read; the other fields are then a guess. */
  error?: string;
}

export class DesignExistsError extends Error {
  constructor(design: string) {
    super(`there is already a design or a folder called ${design}`);
  }
}

/** Nothing there (or not a folder on the way): the only failure that means "not a design". */
const gone = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined; // anything but "not there" throws

function summarize(home: string, name: string): DesignSummary {
  const dir = join(home, name);
  const md = join(dir, 'design.md');
  const base: DesignSummary = { name, title: name, version: 1, updated: new Date(0).toISOString(), openComments: 0 };
  try {
    base.updated = statSync(dir).mtime.toISOString(); // what a design.md that cannot be read is dated by
    base.updated = statSync(md).mtime.toISOString();
    const doc = parseDoc(readFileSync(md, 'utf8'));
    base.title = plainTitle(doc.title) || name;
    base.openComments = doc.comments.filter(c => c.status === 'open').length;
    let raw: string | null = null;
    try {
      raw = readFileSync(join(dir, 'history.json'), 'utf8');
    } catch (e) {
      if (!gone(e)) throw e; // no history yet: it will be version 1 once opened
    }
    if (raw !== null) {
      const h = JSON.parse(raw) as { versions: { v: number }[]; cursor: number };
      base.version = h.versions[h.cursor]!.v;
    }
    return base;
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Every design in `home`, newest change first (an unreadable one last). Only folders with a design.md entry count
 * (a plain folder is not one); one that cannot be read comes with `error` and the rest
 * still list. It only reads: no version is recorded, no file is written.
 */
export function listDesigns(home: string): DesignSummary[] {
  let entries: string[];
  try {
    entries = readdirSync(home);
  } catch (e) {
    if (gone(e)) return [];
    throw e;
  }
  const out: DesignSummary[] = [];
  for (const name of entries) {
    if (!isDesignName(name)) continue;
    try {
      if (!statSync(join(home, name)).isDirectory() || !present(join(home, name, 'design.md'))) continue;
    } catch (e) {
      if (gone(e)) continue;
      out.push({ name, title: name, version: 1, updated: new Date(0).toISOString(), openComments: 0, error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    out.push(summarize(home, name));
  }
  // Newest first; one that cannot be read has no date to go by, so it goes last.
  return out.sort((a, b) => Number(!!a.error) - Number(!!b.error) || b.updated.localeCompare(a.updated) || a.name.localeCompare(b.name));
}

/** Makes the design `name`: its folder and a one-line design.md. Throws DesignExistsError when the name is taken, also when two ask at once. */
export function createDesign(home: string, name: string): void {
  mkdirSync(home, { recursive: true });
  const dir = join(home, name);
  try {
    mkdirSync(dir); // not recursive: the one that gets EEXIST lost
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new DesignExistsError(name);
    throw e;
  }
  try {
    writeFileSync(join(dir, 'design.md'), `# ${name}\n`, { flag: 'wx' });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export class TrashError extends Error {
  constructor(
    message: string,
    readonly code: 'name' | 'none' | 'busy' | 'open',
  ) {
    super(message);
  }
}

/** Where deleted designs go, in `home`: hidden, so never listed as one. */
export const TRASH = '.trash';

export const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/**
 * Deletes the design `name` by moving its folder, whole, to `<home>/.trash/<name>-<date>`, and says where.
 * Refused while an agent works on it, or while another Specfit has it open; one this process has open is
 * for the caller to close after (the server's closeStale does).
 */
export function trashDesign(home: string, name: string, now = new Date()): string {
  if (!isDesignName(name)) throw new TrashError(`"${name}" is not a design name: ${NAME_RULE}`, 'name');
  const dir = join(home, name);
  const st = lstatSync(dir, { throwIfNoEntry: false });
  // As the list counts one: a folder with a design.md entry, also one that cannot be read.
  if (!st?.isDirectory() || !present(join(dir, 'design.md'))) throw new TrashError(`there is no design called ${name}`, 'none');
  if (liveHolder(dir)) throw new TrashError(`an agent is working on it: wait for the round to end, or stop it, then delete ${name}`, 'busy');
  const server = liveHolder(dir, SERVER_LOCK);
  if (server && server.pid !== process.pid) throw new TrashError(`${name} is open in another Specfit (${server.url ?? `pid ${server.pid}`}): delete it there, or stop that one first`, 'open');
  const bin = join(home, TRASH);
  mkdirSync(bin, { recursive: true });
  let to = join(bin, `${name}-${stamp(now)}`);
  for (let n = 2; present(to); n++) to = join(bin, `${name}-${stamp(now)}-${n}`);
  renameSync(dir, to);
  return to;
}

export interface NestedMove {
  moved: string[];
  /**
   * Left where they are: `taken`, the name is already a design (or folder) at the top; `running`, a round is at
   * work in it; `open`, a Specfit has it open, and `detail` is its address if known; `failed`, the move itself was
   * refused, and `detail` says why.
   */
  skipped: { name: string; reason: 'taken' | 'running' | 'open' | 'failed'; detail?: string }[];
  /** What happened to `<home>/design/specfit.json`: moved up, or kept because `<home>/specfit.json` exists; absent when there was none. */
  settings?: 'moved' | 'kept';
}

/**
 * Moves `<home>/design/<name>` to `<home>/<name>` for each design an older build kept there,
 * where that name is free, no round is running in it and no Specfit has it open, and says what it left and why.
 * Nothing is overwritten, a link is never followed, and a design that is itself called
 * "design" is left alone. An older build's `design/specfit.json` goes up too when there is
 * no `<home>/specfit.json`. Throws when `<home>/design` cannot be read.
 */
export function moveNestedDetailed(home: string): NestedMove {
  const out: NestedMove = { moved: [], skipped: [] };
  const nest = join(home, 'design');
  const st = lstatSync(nest, { throwIfNoEntry: false });
  if (!st?.isDirectory() || present(join(nest, 'design.md'))) return out;
  for (const e of readdirSync(nest, { withFileTypes: true })) {
    if (!e.isDirectory() || !isDesignName(e.name) || !lstatSync(join(nest, e.name, 'design.md'), { throwIfNoEntry: false })?.isFile()) continue;
    if (present(join(home, e.name))) {
      out.skipped.push({ name: e.name, reason: 'taken' });
      continue;
    }
    if (liveHolder(join(nest, e.name))) {
      out.skipped.push({ name: e.name, reason: 'running' });
      continue;
    }
    const server = liveHolder(join(nest, e.name), SERVER_LOCK);
    if (server) {
      out.skipped.push({ name: e.name, reason: 'open', detail: server.url ?? `pid ${server.pid}` });
      continue;
    }
    try {
      renameSync(join(nest, e.name), join(home, e.name));
      out.moved.push(e.name);
    } catch (err) {
      out.skipped.push({ name: e.name, reason: 'failed', detail: err instanceof Error ? err.message : String(err) });
    }
  }
  if (lstatSync(join(nest, 'specfit.json'), { throwIfNoEntry: false })?.isFile()) {
    if (present(join(home, 'specfit.json'))) out.settings = 'kept';
    else {
      try {
        renameSync(join(nest, 'specfit.json'), join(home, 'specfit.json'));
        out.settings = 'moved';
      } catch (err) {
        console.error(`specfit: could not move ${join(nest, 'specfit.json')}:`, err);
      }
    }
  }
  return out;
}

/** The names `moveNestedDetailed` moved. */
export const moveNested = (home: string): string[] => moveNestedDetailed(home).moved;
