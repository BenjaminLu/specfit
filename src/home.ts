// Where designs live: one folder per design in the designs folder ("home" in the code),
// `~/Specfit` unless SPECFIT_HOME or --here says otherwise; how a design may be named;
// and how a path is written where a person, or a handoff, reads it.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

const userHome = () => process.env.HOME || homedir();

/** The folder whose children are designs. */
export function designHome(opts: { here?: boolean; cwd: string; env: Record<string, string | undefined> }): string {
  if (opts.here) return join(opts.cwd, 'design');
  if (opts.env.SPECFIT_HOME) return resolve(opts.cwd, opts.env.SPECFIT_HOME);
  return join(opts.env.HOME || homedir(), 'Specfit');
}

/**
 * A design name is one plain path segment: letters (CJK too), digits, `_`, `.` and `-`; no separators, no leading
 * dot; and NFC, so two names that look the same are the same directory (`specfit` normalises what it is given).
 */
export const isDesignName = (name: string) => /^[\p{L}\p{N}\p{M}_-][\p{L}\p{N}\p{M}_.-]*$/u.test(name) && name === name.normalize('NFC');

/** What a design name may be, as a sentence for the person who typed one that is not. */
export const NAME_RULE = 'use letters, digits, "-", "_" and ".", not starting with "."';

/**
 * `path` with every link in it resolved, also when the end of it does not exist yet: the
 * nearest folder that exists is resolved and the rest put back. Two names for one home compare equal.
 */
export function realPath(path: string): string {
  const p = resolve(path);
  try {
    return realpathSync(p);
  } catch {
    const up = dirname(p);
    return up === p ? p : join(realPath(up), basename(p));
  }
}

/**
 * `path`, absolute, with the user's home folder written `~`: what the page and messages
 * show, and what a handoff, which gets shared, carries instead of the account name.
 */
export function tildePath(path: string, home = userHome()): string {
  const p = resolve(path);
  const homes = [resolve(home)];
  try {
    homes.push(realpathSync(home)); // a path may come resolved (a cwd does) when the home folder is a symlink
  } catch {
    // no such folder: only the name as given can match
  }
  for (const h of homes) {
    if (h === sep) continue;
    if (p === h) return '~';
    if (p.startsWith(h + sep)) return `~${p.slice(h.length)}`;
  }
  return p;
}
