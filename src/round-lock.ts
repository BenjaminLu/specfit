// <design>/.round.lock: one round (apply or chat) or one command-line export
// at a time across processes. The in-process `running` set in agent.ts cannot see a
// `specfit export` run from a shell, whose files a round would otherwise take for
// the agent writing outside its working copy, and fail on.
//
// <design>/.server.lock: one Specfit server per design, held by the server from when it
// opens the design until it lets go of it. Two would each take the other's writes for
// the agent's, and both write history.json. It also names the design's address on the
// running server, so a second `specfit <name>` opens that one instead.
//
// A lock is never empty: {pid, at, n} goes into `<lock>.<pid>.<n>` first, and that file
// is hard-linked to the lock, which fails when the lock exists. The holder is gone,
// and the lock stale, when its pid is dead, or when the process now under that pid
// started after the lock was taken (the pid was reused). A lock that cannot be read
// (left by something else) is stale after STALE_UNREADABLE_MS.
//
// Only two things ever remove or replace a lock: a takeover of a stale one, and a
// release. Both run under `<lock>.break`, a short-lived lock of the same kind (link,
// EEXIST), and both re-read the lock under it: a takeover replaces the lock (one
// rename, so it is never missing) only while it still holds the stale text it judged,
// and a release removes it only while it still holds the text this process wrote. So
// two takers of one stale lock cannot both win, and a release never removes another
// process's lock. A breaker left by a process that died holding it (it is held for
// microseconds) is cleared by the same pid test.
//
// The page's own exports do not take the round lock: they go through the store's
// writer, which a round already tells apart from the agent's. A process that exits on
// a signal releases what it holds through releaseHeldLocks() (agent.ts cleanupNow).

import { spawnSync } from 'node:child_process';
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { tildePath } from './home.ts';

export const ROUND_LOCK = '.round.lock';
export const SERVER_LOCK = '.server.lock';
const BREAK = '.break';
const STALE_UNREADABLE_MS = 2000;
/** `ps -o etime` has one-second resolution. */
const START_SLACK_MS = 2000;
/** How long a taker waits for a live breaker: it is held only while a lock is re-read and replaced. */
const BREAKER_WAIT_MS = 2000;

export interface LockHolder {
  pid: number;
  at: string;
  /** The server's address, in a server lock. */
  url?: string;
}

export type LockResult = { ok: true; release(): void } | { ok: false; holder: LockHolder; message: string };

/** Test seams: called at the two points where another process could act. */
export interface LockHooks {
  /** After the stale lock was read and judged, before the breaker is taken. */
  afterRead?(): void;
  /** With the breaker held, before the lock is re-read. */
  underBreaker?(): void;
}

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

/** The live holder of lock `name` in `dir`, or null when there is no lock or its holder is gone. A lock that cannot be read counts for its first seconds. */
export function liveHolder(dir: string, name = ROUND_LOCK): LockHolder | null {
  const path = join(dir, name);
  const raw = readOrNull(path);
  return raw === null || isStale(path, raw) ? null : (parseHolder(raw) ?? { pid: 0, at: '' });
}

function parseHolder(raw: string): LockHolder | null {
  try {
    const j = JSON.parse(raw) as Partial<LockHolder>;
    if (!(Number.isInteger(j.pid) && (j.pid as number) > 0 && typeof j.at === 'string')) return null;
    // Only an address a Specfit server can have: it is opened in a browser and linked on a page.
    return { pid: j.pid!, at: j.at, ...(typeof j.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(j.url) ? { url: j.url } : {}) };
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
export function lockMessage(dir: string, h: LockHolder, name = ROUND_LOCK): string {
  return `(${tildePath(join(dir, name))}, pid ${h.pid}). If no Specfit is running, delete that file.`;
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

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether the lock text `raw` is stale: its holder gone, or unreadable and old. */
function isStale(path: string, raw: string): boolean {
  const holder = parseHolder(raw);
  if (holder) return !holderAlive(holder);
  try {
    return Date.now() - statSync(path).mtimeMs > STALE_UNREADABLE_MS;
  } catch {
    return false;
  }
}

/** A lock's text: unique to this take (`n`), so two takes in one process never read the same. */
const content = (extra: Record<string, string> = {}) => JSON.stringify({ pid: process.pid, at: new Date().toISOString(), n: ++seq, ...extra });

/**
 * Takes `<lock>.break` for a moment, waiting up to `waitMs` for a live holder; clears
 * one whose holder is gone. Returns its release, or null when it stayed taken.
 */
function takeBreaker(lock: string, waitMs: number): (() => void) | null {
  const path = lock + BREAK;
  const mine = content();
  const tmp = `${path}.${process.pid}.${seq}`;
  writeFresh(tmp, mine);
  const t0 = Date.now();
  try {
    for (;;) {
      try {
        linkSync(tmp, path);
        return () => {
          if (readOrNull(path) === mine) rmSync(path, { force: true });
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const raw = readOrNull(path);
      if (raw !== null && isStale(path, raw)) {
        // A breaker whose holder died holding it: moved aside under a name of its own and dropped.
        const aside = `${path}.stale.${process.pid}.${++seq}`;
        try {
          renameSync(path, aside);
          rmSync(aside, { force: true });
        } catch {
          // gone meanwhile
        }
        continue;
      }
      if (Date.now() - t0 >= waitMs) return null;
      sleepSync(2);
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

function takeLock(dir: string, name: string, extra: Record<string, string>, opts: { hooks?: LockHooks; breakerWaitMs?: number; leftover?(raw: string): boolean }): LockResult {
  const path = join(dir, name);
  const mine = content(extra);
  const tmp = `${path}.${process.pid}.${seq}`;
  const busy = (raw: string | null): LockResult => {
    const holder = parseHolder(raw ?? '') ?? { pid: 0, at: '' };
    return { ok: false, holder, message: lockMessage(dir, holder, name) };
  };
  const won = (): LockResult => {
    held.set(path, mine);
    return { ok: true, release: () => releaseLock(path, opts.breakerWaitMs) };
  };
  writeFresh(tmp, mine);
  try {
    for (let tries = 0; tries < 5; tries++) {
      try {
        linkSync(tmp, path);
        return won();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const raw = readOrNull(path);
      if (raw === null) continue; // released meanwhile
      if (!isStale(path, raw) && !opts.leftover?.(raw)) return busy(raw);
      opts.hooks?.afterRead?.();
      const breaker = takeBreaker(path, opts.breakerWaitMs ?? BREAKER_WAIT_MS);
      if (!breaker) return busy(readOrNull(path));
      try {
        opts.hooks?.underBreaker?.();
        // Only a takeover or a release changes an existing lock, and both hold the breaker: what is read now stays until replaced.
        if (readOrNull(path) !== raw) continue; // taken over, or released, meanwhile
        const next = `${path}.${process.pid}.${++seq}.next`;
        writeFresh(next, mine);
        renameSync(next, path);
        return won();
      } finally {
        breaker();
      }
    }
    return busy(readOrNull(path));
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** `opts` are test seams: hooks at the points of a takeover race, and how long to wait for a live breaker. */
export function takeRoundLock(dir: string, opts: { hooks?: LockHooks; breakerWaitMs?: number } = {}): LockResult {
  return takeLock(dir, ROUND_LOCK, {}, opts);
}

/**
 * One server per design; `url` goes into the lock, so a second `specfit <name>` can open the running one.
 * `dir` is the folder's real path. A lock that names this process but is not the one it holds at that path
 * came along with a design folder that was moved or copied while open here: nobody's, and taken over.
 */
export function takeServerLock(dir: string, url: string): LockResult {
  const path = join(dir, SERVER_LOCK);
  return takeLock(dir, SERVER_LOCK, { url }, { leftover: raw => parseHolder(raw)?.pid === process.pid && held.get(path) !== raw });
}

/** Removes the lock at `path` if it is still the one this process took; under the breaker, like a takeover. */
function releaseLock(path: string, breakerWaitMs = BREAKER_WAIT_MS): void {
  const mine = held.get(path);
  held.delete(path);
  // Gone with its folder (a design deleted or moved), or another's by now: nothing here to remove.
  if (mine === undefined || readOrNull(path) !== mine) return;
  let breaker: (() => void) | null;
  try {
    breaker = takeBreaker(path, breakerWaitMs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // the folder went just now
    throw e;
  }
  try {
    // Without the breaker (one held for seconds), the same check still keeps another process's lock.
    if (readOrNull(path) === mine) rmSync(path, { force: true });
  } finally {
    breaker?.();
  }
}

/** Releases every lock this process holds (the file still names this pid); for exits that skip `finally`. */
export function releaseHeldLocks(): void {
  for (const path of [...held.keys()]) {
    if (parseHolder(readOrNull(path) ?? '')?.pid === process.pid) releaseLock(path);
    else held.delete(path);
  }
}
