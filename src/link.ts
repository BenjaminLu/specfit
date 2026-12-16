// A design's link to a repo on this machine, read only: `<design>/.local.json`,
// `{ "repo": "<absolute path>" }`. The file is this machine's: git ignores it where Specfit
// writes its .gitignore (src/chat.ts), and it is in no export, no handoff and no copy given
// to the agent. Keys other than `repo` are someone else's and are kept. The linked repo is
// only ever read (`repoContext` in src/importer.ts): nothing here writes into it.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { atomicWrite } from './store.ts';

export const LOCAL_FILE = '.local.json';

/** A path that cannot be linked, with a message for the person who gave it. */
export class LinkError extends Error {}

/** `~` and `~/…` in a path a person typed, written out. */
export function expandTilde(p: string, home = process.env.HOME || homedir()): string {
  return p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p;
}

/** The linked repo and, when `.local.json` could not be read, why (a broken file is no link, not a crash). */
export function readLinkDetailed(dir: string): { repo: string | null; problem?: string } {
  const file = join(dir, LOCAL_FILE);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return { repo: null };
    return { repo: null, problem: e instanceof Error ? e.message : String(e) };
  }
  try {
    const j: unknown = JSON.parse(text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { repo: null, problem: 'it is not a JSON object' };
    const repo = (j as { repo?: unknown }).repo;
    if (repo === undefined) return { repo: null };
    if (typeof repo !== 'string' || !isAbsolute(repo)) return { repo: null, problem: 'repo is not an absolute path' };
    return { repo };
  } catch (e) {
    return { repo: null, problem: e instanceof Error ? e.message : String(e) };
  }
}

/** The repo this design is linked to, or null: none, or a `.local.json` that cannot be read. */
export const readLink = (dir: string): string | null => readLinkDetailed(dir).repo;

/** Whether `path` is a folder inside a git work tree (the work tree's top, or a subfolder of it). */
export function isWorkTree(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  const r = spawnSync('git', ['-C', path, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === 'true';
}

/**
 * The path to store for a repo the person gave: it must be absolute and a git work tree. Returns it
 * resolved (`.` and `..` written out); links are left as given. Throws LinkError.
 */
export function checkRepoPath(given: string): string {
  if (!isAbsolute(given)) throw new LinkError(`the repo path must be absolute (it starts with /): ${given}`);
  const path = resolve(given);
  if (!isWorkTree(path)) throw new LinkError(`the repo path is not a git work tree: ${path}`);
  return path;
}

/**
 * Links the design to `repo` (an absolute path, as checkRepoPath returns it), or with null removes the
 * link. Written atomically; other keys in the file stay. A file that cannot be read is replaced.
 */
export function writeLink(dir: string, repo: string | null): void {
  const file = join(dir, LOCAL_FILE);
  let keep: Record<string, unknown> = {};
  try {
    const j: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (j && typeof j === 'object' && !Array.isArray(j)) keep = j as Record<string, unknown>;
  } catch {
    // none, or broken: nothing to keep
  }
  delete keep.repo;
  const next = repo === null ? keep : { repo, ...keep };
  if (!Object.keys(next).length) {
    if (existsSync(file)) rmSync(file);
    return;
  }
  atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
}
