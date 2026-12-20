// Round 4: targets in an agent's reply are found by their ASCII kind prefix and the longest known target
// that starts there, so a target glued to Chinese text still links, and no reply text, however long or
// odd, takes more than a moment (the reply is the agent's, and not to be trusted).
import { describe, expect, test } from 'bun:test';
import { linksIn, MAX_REPLY_CHARS, replyText } from '../src/chat.ts';
import { parseDoc } from '../src/parse/doc.ts';
import { replyHTML } from '../ui/reply.ts';

(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {} };
(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {} });

const md = '# T\n\n<!-- @id 登入 -->\nSome paragraph.\n\n```flow id=checkout\nflowchart LR\n  pay[Pay] --> done[Done]\n```\n\n```flow id=結帳\nflowchart LR\n  a[A] --> b[B]\n```\n';
const doc = parseDoc(md);

describe('targets glued to Chinese text', () => {
  const cases: [string, string[]][] = [
    ['請看flow:checkout#pay這一步', ['flow:checkout#pay']],
    ['見flow:checkout#pay。', ['flow:checkout#pay']],
    ['flow:checkout#pay的按鈕', ['flow:checkout#pay']],
    ['prose:doc#登入段落', ['prose:doc#登入']],
    ['see flow:checkout#pay.', ['flow:checkout#pay']],
    ['`flow:結帳#a` and flow:結帳#b', ['flow:結帳#a', 'flow:結帳#b']],
    ['xflow:checkout#pay is not a target', []],
  ];
  for (const [reply, want] of cases) {
    test(`linksIn ${JSON.stringify(reply)}`, () => expect(linksIn(reply, doc)).toEqual(want));
    test(`replyHTML ${JSON.stringify(reply)}`, () => {
      const html = replyHTML(reply, want);
      for (const t of want) expect(html).toContain(`data-jump="${t}"`);
      expect((html.match(/data-jump=/g) ?? []).length).toBe(want.length);
    });
  }
});

describe('long, odd replies take a moment at most', () => {
  const known = ['flow:checkout#pay', 'flow:a#b'];
  for (const [name, reply] of [
    ['flow: repeated to 200 KB', 'flow:'.repeat(40_000)],
    ["'flow:a#' and 200 KB of -", `flow:a#${'-'.repeat(200_000)}`],
    ['flow:checkout#pay repeated', 'flow:checkout#pay'.repeat(12_000)],
  ] as const) {
    test(`linksIn: ${name}`, () => {
      const t0 = performance.now();
      linksIn(reply, doc);
      expect(performance.now() - t0).toBeLessThan(200);
    });
    test(`replyHTML: ${name}`, () => {
      const t0 = performance.now();
      replyHTML(reply, known);
      expect(performance.now() - t0).toBeLessThan(200);
    });
  }
});

test('a reply over 64 KB is kept cut, saying so', () => {
  const r = replyText('a'.repeat(MAX_REPLY_CHARS + 500));
  expect(r.length).toBeLessThan(MAX_REPLY_CHARS + 20);
  expect(r.endsWith('…(cut)')).toBe(true);
  expect(replyText('short')).toBe('short');
});

describe('Round 5 M1: a known target only where its id ends', () => {
  const md5 = '# T\n\n<!-- @id p-1 -->\nSome paragraph.\n\n```flow id=checkout\nflowchart LR\n  pay[Pay] --> payment[Payment]\n  done[Done]\n```\n';
  const d = parseDoc(md5);
  const known = ['flow:checkout#pay', 'flow:checkout#payment', 'flow:checkout#done', 'prose:doc#p-1'];
  const cases: [string, string[]][] = [
    ['I removed flow:checkout#payConfirm', []],
    ['see prose:doc#p-12', []],
    ['flow:checkout#done-v2 node', []],
    ['flow:checkout#done_x', []],
    ['flow:checkout#pay.x', []],
    ['flow:checkout#pay:', ['flow:checkout#pay']],
    ['flow:checkout#pay.', ['flow:checkout#pay']],
    ['flow:checkout#pay-', ['flow:checkout#pay']],
    ['flow:checkout#pay>', ['flow:checkout#pay']],
    ['x flow:checkout#payment.', ['flow:checkout#payment']],
    ['flow:checkout#pay flow:checkout#done', ['flow:checkout#pay', 'flow:checkout#done']],
    ['請看flow:checkout#pay這一步', ['flow:checkout#pay']],
    ['見flow:checkout#pay。', ['flow:checkout#pay']],
    ['flow:checkout#pay的按鈕', ['flow:checkout#pay']],
    ['prose:doc#p-1段落', ['prose:doc#p-1']],
  ];
  for (const [reply, want] of cases) {
    test(`${JSON.stringify(reply)} → ${JSON.stringify(want)}`, () => {
      expect(linksIn(reply, d)).toEqual(want);
      const html = replyHTML(reply, known);
      expect((html.match(/data-jump="[^"]*"/g) ?? []).map(s => s.slice(11, -1))).toEqual(want);
    });
  }
});

describe('Round 5: replyHTML stays quick on big replies and big designs', () => {
  test('16,000 list items against 2,000 known targets render in under 300 ms', () => {
    const known = Array.from({ length: 2000 }, (_, i) => `flow:f${i % 40}#n${i}`);
    const text = Array.from({ length: 16_000 }, (_, i) => `- item flow:f${i % 40}#n${i % 2000} here`).join('\n');
    const t0 = performance.now();
    const html = replyHTML(text, known);
    expect(performance.now() - t0).toBeLessThan(300);
    expect((html.match(/<li>/g) ?? []).length).toBe(16_000);
  });
  test("64 KB of an unclosed '**a ' renders in under 200 ms", () => {
    const text = '**a '.repeat(16 * 1024);
    const t0 = performance.now();
    replyHTML(text, []);
    expect(performance.now() - t0).toBeLessThan(200);
  });
  test('a list with 64 KB of blank lines inside renders in under 200 ms', () => {
    const text = `- a\n${'\n'.repeat(64 * 1024)}- b`;
    const t0 = performance.now();
    replyHTML(text, []);
    expect(performance.now() - t0).toBeLessThan(200);
  });
  test('bold still reads as before', () => {
    expect(replyHTML('a **b c** d', [])).toBe('<p>a <b>b c</b> d</p>');
    expect(replyHTML('**x** and **y**', [])).toBe('<p><b>x</b> and <b>y</b></p>');
    expect(replyHTML('2 ** 3 is not bold **', [])).not.toContain('<b>');
  });
});
