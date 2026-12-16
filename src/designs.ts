// The designs folder as a list, and the few things done to the folder as a whole:
// reading every design for the home page (read only), making a new one, and moving up
// the designs an older build kept one level down, in `<home>/design/<name>`.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDesignName } from './home.ts';
import { parseDoc } from './parse/doc.ts';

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

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

function summarize(home: string, name: string): DesignSummary {
  const dir = join(home, name);
  const md = join(dir, 'design.md');
  const base: DesignSummary = { name, title: name, version: 1, updated: new Date(0).toISOString(), openComments: 0 };
  try {
    base.updated = statSync(dir).mtime.toISOString(); // what a design.md that cannot be read is dated by
    base.updated = statSync(md).mtime.toISOString();
    const doc = parseDoc(readFileSync(md, 'utf8'));
    base.title = doc.title || name;
    base.openComments = doc.comments.filter(c => c.status === 'open').length;
    const hist = join(dir, 'history.json');
    if (existsSync(hist)) {
      const h = JSON.parse(readFileSync(hist, 'utf8')) as { versions: { v: number }[]; cursor: number };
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
  } catch {
    return [];
  }
  const out: DesignSummary[] = [];
  for (const name of entries) {
    if (!isDesignName(name)) continue;
    try {
      if (!statSync(join(home, name)).isDirectory() || !present(join(home, name, 'design.md'))) continue;
    } catch {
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

/**
 * Moves `<home>/design/<name>` to `<home>/<name>` for each design an older build kept there,
 * where that name is free, and returns the names it moved. Nothing is overwritten, a link is
 * never followed, and a design that is itself called "design" is left alone.
 */
export function moveNested(home: string): string[] {
  const nest = join(home, 'design');
  const st = lstatSync(nest, { throwIfNoEntry: false });
  if (!st?.isDirectory() || present(join(nest, 'design.md'))) return [];
  const moved: string[] = [];
  for (const e of readdirSync(nest, { withFileTypes: true })) {
    if (!e.isDirectory() || !isDesignName(e.name) || !lstatSync(join(nest, e.name, 'design.md'), { throwIfNoEntry: false })?.isFile()) continue;
    if (present(join(home, e.name))) continue;
    try {
      renameSync(join(nest, e.name), join(home, e.name));
      moved.push(e.name);
    } catch (err) {
      console.error(`specfit: could not move ${join(nest, e.name)}:`, err);
    }
  }
  return moved;
}
