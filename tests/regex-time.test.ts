// Every regex literal in src/ and ui/ is run against adversarial text of about 16 KB: runs of one
// character, of pairs, and of each after a prefix that leads a pattern on (a heading mark, a piece line,
// a marker, a link). None may take longer than 50 ms. Much of the text Specfit reads is written by
// someone else (an agent's design.md and replies, imported pages), so a pattern that backtracks without
// bound is a way to hang the server or the page. A regex only ever run on bounded input goes in ALLOW,
// with the reason.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const N = 16 * 1024;
const LIMIT_MS = 50;
// Each text is tried at 1 KB first; only one that takes a noticeable time there (a pattern that grows
// with the square of the text takes 1/256 of its 16 KB time) is tried again at 16 KB. This keeps the test
// to seconds.
const SMALL = 1024;
const SCREEN_MS = 0.15;

/** `file:line /source/`: why it is safe though slow on the generators. */
const ALLOW: Record<string, string> = {};

const files: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (f === 'vendor' || f === 'node_modules') continue;
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.ts')) files.push(p);
  }
};
walk(join(ROOT, 'src'));
walk(join(ROOT, 'ui'));

const LITERAL = /(?<=[=(,:!&|?{};[]\s*|return\s+)\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+)\/([dgimsuvy]*)/g;
const BASE = [' ', '\t', '\n', 'a', '-', '*', '`', '#', '|', ':', '.', '_', '/', '(', ')', '[', ']', '<', '>', '"', "'", '\\', '@', ',', '!', '=', '1', '{', '}', '&', ';', 'é', '+', '~', '%'];
const LEADS = ['', ' ', 'a', '# a', '## a', 'piece: a | ', 'piece: a | b | ', '- ', '| a', '**a', '*a', '`a', '[a', '[a](x', '[a](x "', '<a', '<!-- @sf-comment ', '<!-- @id ', 'a:', 'a->b', 'Note over a', '{', 'flow:a#', 'http://a', '> ', '1. '];

/** The adversarial texts for a pattern: about N characters each, ending in what it does not expect. */
function* texts(source: string, N: number): Generator<string> {
  const words = new Set(source.match(/[A-Za-z]{2,12}/g) ?? []);
  const chars = [...BASE, ...words];
  for (const c of chars) yield `${c.repeat(Math.ceil(N / c.length))}\u0001`;
  for (const a of [' ', '\t', '-', '*', '`', '#', '|', 'a', ':', '\\', '[', '(', '\n'])
    for (const b of chars.slice(0, 40)) if (a !== b) yield `${(a + b).repeat(N / 2)}\u0001`;
  for (const lead of LEADS)
    for (const f of [' ', '\t', 'a', '-', '*', ' a', '- ', ' #', '`', '|', '[', '(', '.', ':', '\n', ' \n', '{'])
      for (const end of ['\u0001', '|x', 'b']) yield lead + f.repeat(Math.ceil(N / f.length)) + end;
}

test('no regex in src/ or ui/ takes over 50 ms on 16 KB of adversarial text', () => {
  const slow: string[] = [];
  let tried = 0;
  for (const f of files) {
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/^\s*(?:\/\/|\*)/.test(line)) return;
        for (const m of line.matchAll(LITERAL)) {
          let re: RegExp;
          try {
            re = new RegExp(m[1]!, `${m[2]!.replace(/[gy]/g, '')}g`);
          } catch {
            continue;
          }
          const where = `${relative(ROOT, f)}:${i + 1} /${m[1]}/`;
          if (ALLOW[where]) continue;
          tried++;
          const time = (s: string) => {
            const t = performance.now();
            s.replace(re, '');
            return performance.now() - t;
          };
          // The same texts at each size, in step; a slow one grows through the sizes, stopping as soon
          // as it is over the limit (a pattern cubic in the text would run for minutes at 16 KB).
          const sizes = [SMALL, 2048, 4096, 8192, N].map(n => texts(m[1]!, n));
          let bad = '';
          for (const s of sizes[0]!) {
            const larger = sizes.slice(1).map(g => g.next().value!);
            if (bad || time(s) < SCREEN_MS) continue;
            for (const l of larger) {
              const ms = time(l);
              if (ms > LIMIT_MS) {
                bad = `${ms.toFixed(0)} ms at ${l.length} chars: ${where} on ${JSON.stringify(l.slice(0, 14))}…`;
                break;
              }
            }
          }
          if (bad) slow.push(bad);
        }
      });
  }
  expect(tried).toBeGreaterThan(200);
  expect(slow).toEqual([]);
}, 600_000);
