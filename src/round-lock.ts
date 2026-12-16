// <design>/.round.lock: one round (apply or chat) or one command-line export
// at a time across processes. The in-process `running` set in agent.ts cannot see a
// `specfit export` run from a shell, whose files a round would otherwise take for
// the agent writing outside its working copy, and fail on.
//
// The lock is never empty: {pid, at} goes into `.round.lock.<pid>.<n>` first, and
// that file is hard-linked to `.round.lock`, which fails when the lock exists. The
// holder is gone, and the lock stale, when its pid is dead, or when the process now
// under that pid started after the lock was taken (the pid was reused). A stale lock
// is renamed aside to a name of its own and only then replaced, so two processes
// taking over the same stale lock cannot both win. A lock that cannot be read (left
// by something else) is stale after STALE_UNREADABLE_MS.
//
// The page's own exports do not take the lock: they go through the store's writer,
// which a round already tells apart from the agent's. A process that exits on a
// signal releases what it holds through releaseHeldLocks() (agent.ts cleanupNow).

import { spawnSync } from 'node:child_process';
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { tildePath } from './home.ts';

export const ROUND_LOCK = '.round.lock';
const STALE_UNREADABLE_MS = 2000;
/** `ps -o etime` has one-second resolution. */
const START_SLACK_MS = 2000;

export interface LockHolder {
  pid: number;
  at: string;
}

export type LockResult = { ok: true; release(): void } | { ok: false; holder: LockHolder; message: string };

/** Locks this process holds: path → the exact content it wrote. */
const held = new Map<string, string>();
let seq = 0;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * When process `pid` started, from ps's elapsed time (`[[dd-]hh:]mm:ss`, which does
 * not depend on the time zone the way `lstart` does); null when ps cannot say.
 */
function startedAt(pid: number): number | null {
  try {
    const r = spawnSync('ps', ['-o', 'etime=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
    const m = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(r.stdout);
    if (r.status !== 0 || !m) return null;
    const [, d = '0', h = '0', min, sec] = m;
    return Date.now() - (((Number(d) * 24 + Number(h)) * 60 + Number(min)) * 60 + Number(sec)) * 1000;
  } catch {
    return null;
  }
}

/** Whether the process that took the lock still runs: alive, and not a newer process under a reused pid. */
export function holderAlive(h: LockHolder): boolean {
  if (!alive(h.pid)) return false;
  const at = Date.parse(h.at);
  const start = startedAt(h.pid);
  return start === null || !Number.isFinite(at) || start <= at + START_SLACK_MS;
}

/** The live holder of `dir`'s lock, or null when there is no lock or its holder is gone. A lock that cannot be read counts for its first seconds. */
export function liveHolder(dir: string): LockHolder | null {
  const path = join(dir, ROUND_LOCK);
  const raw = readOrNull(path);
  if (raw === null) return null;
  const holder = parseHolder(raw);
  if (holder) return holderAlive(holder) ? holder : null;
  try {
    return Date.now() - statSync(path).mtimeMs > STALE_UNREADABLE_MS ? null : { pid: 0, at: '' };
  } catch {
    return null;
  }
}

function parseHolder(raw: string): LockHolder | null {
  try {
    const j = JSON.parse(raw) as Partial<LockHolder>;
    return Number.isInteger(j.pid) && (j.pid as number) > 0 && typeof j.at === 'string' ? { pid: j.pid!, at: j.at } : null;
  } catch {
    return null;
  }
}

const readOrNull = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

/** Names the file, so the captain can clear a lock nothing holds. */
export function lockMessage(dir: string, h: LockHolder): string {
  return `(${tildePath(join(dir, ROUND_LOCK))}, pid ${h.pid}). If no Specfit is running, delete that file.`;
}

function writeFresh(path: string, text: string): void {
  rmSync(path, { force: true });
  const fd = openSync(path, 'wx');
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

export function takeRoundLock(dir: string): LockResult {
  const path = join(dir, ROUND_LOCK);
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  const tmp = `${path}.${process.pid}.${++seq}`;
  const busy = (holder: LockHolder): LockResult => ({ ok: false, holder, message: lockMessage(dir, holder) });
  writeFresh(tmp, mine);
  try {
    for (let tries = 0; tries < 5; tries++) {
      try {
        linkSync(tmp, path);
        held.set(path, mine);
        return { ok: true, release: () => releaseLock(path) };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const raw = readOrNull(path);
      if (raw === null) continue; // released meanwhile
      const holder = parseHolder(raw);
      let stale: boolean;
      if (holder) stale = !holderAlive(holder);
      else {
        try {
          stale = Date.now() - statSync(path).mtimeMs > STALE_UNREADABLE_MS;
        } catch {
          continue;
        }
      }
      if (!stale) return busy(holder ?? { pid: 0, at: '' });
      // Move the stale lock out of the way under a name only this attempt uses.
      const aside = `${path}.stale.${process.pid}.${++seq}`;
      try {
        renameSync(path, aside);
      } catch {
        continue; // another process moved it first
      }
      const moved = readOrNull(aside);
      rmSync(aside, { force: true });
      if (moved !== raw) {
        // Between the read and the rename another process replaced the stale lock with its own: put it back.
        if (moved !== null) {
          try {
            writeFresh(aside, moved);
            linkSync(aside, path);
          } catch {
            // a third process holds it now; either way it is not ours
          } finally {
            rmSync(aside, { force: true });
          }
        }
        const h = moved === null ? null : parseHolder(moved);
        if (h) return busy(h);
      }
    }
    return busy(parseHolder(readOrNull(path) ?? '') ?? { pid: 0, at: '' });
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Removes the lock at `path` if it is still the one this process took. */
function releaseLock(path: string): void {
  const mine = held.get(path);
  held.delete(path);
  if (mine !== undefined && readOrNull(path) === mine) rmSync(path, { force: true });
}

/** Releases every lock this process holds (the file still names this pid); for exits that skip `finally`. */
export function releaseHeldLocks(): void {
  for (const path of [...held.keys()]) {
    if (parseHolder(readOrNull(path) ?? '')?.pid === process.pid) releaseLock(path);
    else held.delete(path);
  }
}
