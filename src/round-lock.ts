// design/<name>/.round.lock: one round (apply or chat) or one command-line export
// at a time across processes. The in-process `running` set in agent.ts cannot see a
// `specfit export` run from a shell, whose files a round would otherwise take for
// the agent writing outside its working copy, and fail on.
//
// The file is created with O_EXCL and holds {pid, at}. A lock whose pid is no longer
// alive is stale (its holder was killed) and is taken over. A lock that is still
// empty or unreadable after STALE_EMPTY_MS is also stale: its holder died between
// creating and writing it. The page's own exports do not take the lock: they go
// through the store's writer, which a round already tells apart from the agent's.

import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const ROUND_LOCK = '.round.lock';
const STALE_EMPTY_MS = 2000;

export interface LockHolder {
  pid: number;
  at: string;
}

export type LockResult = { ok: true; release(): void } | { ok: false; holder: LockHolder };

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

function readHolder(path: string): LockHolder | null {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockHolder>;
    return Number.isInteger(j.pid) && (j.pid as number) > 0 && typeof j.at === 'string' ? { pid: j.pid!, at: j.at } : null;
  } catch {
    return null;
  }
}

export function takeRoundLock(dir: string): LockResult {
  const path = join(dir, ROUND_LOCK);
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  for (let tries = 0; tries < 3; tries++) {
    let fd: number;
    try {
      fd = openSync(path, 'wx');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const raw = (() => {
        try {
          return readFileSync(path, 'utf8');
        } catch {
          return null; // released meanwhile
        }
      })();
      if (raw === null) continue;
      const holder = readHolder(path);
      let stale: boolean;
      if (holder) stale = !alive(holder.pid);
      else {
        try {
          stale = Date.now() - statSync(path).mtimeMs > STALE_EMPTY_MS;
        } catch {
          continue;
        }
      }
      if (!stale) return { ok: false, holder: holder ?? { pid: 0, at: '' } };
      // Remove it only if it is still the stale lock we read, not one taken meanwhile.
      try {
        if (readFileSync(path, 'utf8') === raw) rmSync(path, { force: true });
      } catch {
        // gone already
      }
      continue;
    }
    try {
      writeSync(fd, mine);
    } finally {
      closeSync(fd);
    }
    return {
      ok: true,
      release() {
        try {
          if (readFileSync(path, 'utf8') === mine) rmSync(path, { force: true });
        } catch {
          // already gone
        }
      },
    };
  }
  const holder = readHolder(path);
  return { ok: false, holder: holder ?? { pid: 0, at: '' } };
}
