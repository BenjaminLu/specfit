// A design's links to repos on this machine, read only: `<design>/.local.json`,
// `{ "links": [{ "repo": "<absolute path>", "path"?: "<subfolder>", "branch": "<name>" }] }`. A repo is only reference
// context for the agent; the branch says which one of a monorepo's features is meant, and a spec may
// name several repos and branches. The file is this machine's: git ignores it where Specfit writes
// its .gitignore (src/chat.ts), and it is in no export, no handoff and no copy given to the agent.
// Keys other than `links` are someone else's and are kept (`refs`, src/refs.ts, is one). What is read from a link is in
// src/repo-read.ts; nothing here writes into a repo.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { atomicWrite, recordGone } from './store.ts';

export const LOCAL_FILE = '.local.json';

export interface Link {
  /** The absolute path of a git work tree. */
  repo: string;
  /** The folder inside it to read, when not all of it. Kept apart, since only the linked branch may have it. */
  path?: string;
  branch: string;
}

/** A path or branch that cannot be linked, with a message for the person who gave it. */
export class LinkError extends Error {}

/** `~` and `~/…` in a path a person typed, written out. */
export function expandTilde(p: string, home = process.env.HOME || homedir()): string {
  return p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p;
}

/** git, with no fsmonitor and no optional lock: it must never touch the work tree it reads from. */
export function git(cwd: string, args: string[], opts: { binary?: boolean } = {}) {
  return spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', cwd, ...args], {
    encoding: opts.binary ? 'buffer' : 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** The linked folder as an absolute path. */
export const linkedPath = (l: Link): string => join(l.repo, l.path ?? '');

const sameLink = (a: Link, b: Link) => linkedPath(a) === linkedPath(b) && a.branch === b.branch;

/** The links in `.local.json`, and when it could not be read (or an entry was not a link), why. A broken file is no link, not a crash. */
export function readLinksDetailed(dir: string): { links: Link[]; problem?: string } {
  let text: string;
  try {
    text = readFileSync(join(dir, LOCAL_FILE), 'utf8');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return { links: [] };
    return { links: [], problem: e instanceof Error ? e.message : String(e) };
  }
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { links: [], problem: e instanceof Error ? e.message : String(e) };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { links: [], problem: 'it is not a JSON object' };
  const raw = (j as { links?: unknown }).links;
  if (raw === undefined) return { links: [] };
  if (!Array.isArray(raw)) return { links: [], problem: 'links is not a list' };
  const links: Link[] = [];
  let bad = 0;
  for (const x of raw) {
    const l = x as Partial<Link> | null;
    if (l && typeof l.repo === 'string' && isAbsolute(l.repo) && typeof l.branch === 'string' && l.branch && (l.path === undefined || typeof l.path === 'string')) {
      if (!links.some(k => sameLink(k, l as Link))) links.push({ repo: l.repo, ...(l.path ? { path: l.path } : {}), branch: l.branch });
    } else bad++;
  }
  return { links, ...(bad ? { problem: `${bad} entr${bad === 1 ? 'y is' : 'ies are'} not a repo and a branch` } : {}) };
}

export const readLinks = (dir: string): Link[] => readLinksDetailed(dir).links;

/** The keys of `.local.json` as an object: none, or a broken file, is `{}`. */
export function readLocal(dir: string): Record<string, unknown> {
  try {
    const j: unknown = JSON.parse(readFileSync(join(dir, LOCAL_FILE), 'utf8'));
    if (j && typeof j === 'object' && !Array.isArray(j)) return j as Record<string, unknown>;
  } catch {
    // none, or broken
  }
  return {};
}

/** Sets one key of `.local.json` (an empty list removes it), keeping the others; no key left removes the file. */
export function writeLocalKey(dir: string, key: string, value: unknown[]): void {
  const file = join(dir, LOCAL_FILE);
  const keep = readLocal(dir);
  delete keep[key];
  const next = value.length ? { [key]: value, ...keep } : keep;
  if (!Object.keys(next).length) {
    if (existsSync(file)) (recordGone(file), rmSync(file));
    return;
  }
  atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
}

const writeLinks = (dir: string, links: Link[]): void => writeLocalKey(dir, 'links', links);

/** Adds a link (as resolveLink returns it); the same repo and branch again changes nothing. Returns whether it was new. */
export function addLink(dir: string, link: Link): boolean {
  const links = readLinks(dir);
  if (links.some(k => sameLink(k, link))) return false;
  writeLinks(dir, [...links, link]);
  return true;
}

/** Removes the links to `path` (an absolute path): the one on `branch`, or with no branch every one. Returns how many. */
export function removeLinks(dir: string, path: string, branch?: string): number {
  const links = readLinks(dir);
  const left = links.filter(l => !(linkedPath(l) === path && (branch === undefined || l.branch === branch)));
  if (left.length !== links.length) writeLinks(dir, left);
  return links.length - left.length;
}

/** Whether `path` is a folder inside a git work tree (the work tree's top, or a subfolder of it). */
export function isWorkTree(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  const r = git(path, ['rev-parse', '--is-inside-work-tree']);
  return r.status === 0 && String(r.stdout).trim() === 'true';
}

/** Whether `branch` is a local branch of the repo at `path` with a commit on it. */
export const hasBranch = (path: string, branch: string): boolean => git(path, ['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]).status === 0;

/**
 * The link for a repo path and a branch the person gave: the path must be absolute and a git work tree
 * (resolved, `.` and `..` written out; links left as given), the branch a local branch there, by default the
 * one checked out. Throws LinkError.
 */
export function resolveLink(given: string, branch?: string): Link {
  if (!isAbsolute(given)) throw new LinkError(`the repo path must be absolute (it starts with /): ${given}`);
  const repo = resolve(given);
  if (!isWorkTree(repo)) throw new LinkError(`the repo path is not a git work tree: ${repo}`);
  if (branch === undefined) {
    const head = git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const name = String(head.stdout).trim();
    if (head.status !== 0 || !name) throw new LinkError(`${repo} has no branch checked out (a detached HEAD): say which one with a branch`);
    branch = name;
  }
  if (!hasBranch(repo, branch)) throw new LinkError(`the repo has no branch ${branch} with a commit on it: ${repo}`);
  // Strip the subfolder from the path as it was given, so a link on the way to the repo stays as the person wrote it.
  const path = String(git(repo, ['rev-parse', '--show-prefix']).stdout).replace(/\/?\n$/, '');
  if (!path) return { repo, branch };
  const top = repo.endsWith(`/${path}`) ? repo.slice(0, -path.length - 1) : String(git(repo, ['rev-parse', '--show-toplevel']).stdout).replace(/\n$/, '');
  return { repo: top, path, branch };
}
