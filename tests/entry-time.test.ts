// The readers that take text written by someone else (an agent's design.md and replies, imported and
// linked pages) are timed on text made to be slow: deep nesting, openers that never close, long runs, very
// many items. Each has 300 ms at 64 KB, and 2 s at the longest text it is ever given, timed there in a process
// of its own. None may throw. The shapes are in entry-shapes.ts.
// regex-time.test.ts holds single patterns to a limit; this holds whole readers, where the time is as
// often in recursion, padding or a library.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { fill, gates, rep, type Shape } from './entry-shapes.ts';

const KB = 1024;
const AT_64 = 300;
const AT_CAP = 2000;

/** Over its limit, or what went wrong; once more when a little over: a pause of the machine is not the reader's time. */
function over(limit: number, size: number, run: () => number): string | null {
  try {
    let ms = run();
    if (ms > limit && ms < limit * 3) ms = Math.min(ms, run());
    return ms > limit ? `${ms.toFixed(0)} ms at ${size} characters` : null;
  } catch (e) {
    return `failed at ${size} characters: ${String(e).slice(0, 200)}`;
  }
}

/** The milliseconds of one call at the reader's longest text, in a fresh process; its start is not in them. */
function alone(reader: string, shape: string): number {
  const p = Bun.spawnSync([process.execPath, join(import.meta.dir, 'entry-shapes.ts'), reader, shape], { timeout: 20_000, stderr: 'pipe' });
  const ms = Number.parseFloat(p.stdout.toString());
  if (p.exitCode !== 0 || Number.isNaN(ms)) throw new Error(p.exitCode === null ? 'stopped after 20 s' : p.stderr.toString().slice(-200));
  return ms;
}

for (const [name, { cap, load, shapes }] of Object.entries(gates)) {
  describe(name, () => {
    for (const [shape, make] of Object.entries(shapes)) {
      test(shape, async () => {
        const read = await load();
        // Sizes grow, so nothing runs for minutes.
        for (const n of [256, 300, 512, KB, 4 * KB, 16 * KB, 64 * KB].filter(n => n <= cap)) {
          const text = make(n).slice(0, cap);
          expect(over(AT_64, text.length, () => {
            const t = performance.now();
            read(text);
            return performance.now() - t;
          })).toBeNull();
        }
        if (cap > 64 * KB) expect(over(AT_CAP, cap, () => alone(name, shape))).toBeNull();
      }, 60_000);
    }
  });
}

// The shapes above are the ones someone thought of. These are every two pieces of Markdown put together:
// over and over, one after the other, and one at the end of a line before the other.
const PIECES = ['[', ']', '(', ')', '](', '[a](', '[](', '[a](<', '[a](x', '![', '**', '*', '`', '``', '\\', '<', '<br', '"', ' ', '  ', '\n', '|', '-', '- ', '> ', '>', '1. ', '1', '#', 'a', '```\n', '(a)', '|-', ' "', ':-', '<!-- @sf-comment '];
describe('every two pieces', () => {
  for (const name of ['inlineHTML', 'plainText', 'blockHTML', 'mdHTML', 'replyHTML', 'withoutMarkers']) {
    test(name, async () => {
      const f = await gates[name]!.load();
      const time = (s: string) => {
        const t = performance.now();
        f(s);
        return performance.now() - t;
      };
      const slow: string[] = [];
      for (const a of PIECES) for (const b of PIECES) {
        const shapes: Shape[] = [rep(a + b), n => a + fill(b, n), n => `${fill(b, n / 2)}\n${fill(a, n / 2)}`];
        shapes.forEach((shape, k) => {
          // Time that grows with the square of the text is well over 1 ms at 4 KB when it is over the budget at 64 KB.
          if (slow.length > 5 || time(shape(4 * KB)) < 1) return;
          if (time(shape(16 * KB)) < AT_64 / 16) return;
          const s = shape(64 * KB);
          const ms = Math.min(time(s), time(s));
          if (ms > AT_64) slow.push(`${ms.toFixed(0)} ms: ${JSON.stringify([a, b])} as ${['a pair again and again', 'the second after the first', 'a line of each'][k]}`);
        });
      }
      expect(slow).toEqual([]);
    }, 120_000);
  }
});
