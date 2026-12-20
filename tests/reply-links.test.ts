// Round 4: targets in an agent's reply are found by their ASCII kind prefix and the longest known target
// that starts there, so a target glued to Chinese text still links, and no reply text, however long or
// odd, takes more than a moment (the reply is the agent's, and not to be trusted).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChat, linksIn, MAX_REPLY_CHARS, readChat, replyText } from '../src/chat.ts';
import { append, readDiscussion, startDiscussion } from '../src/discuss/log.ts';
import { parsePieces } from '../src/scope.ts';
import { parseDoc } from '../src/parse/doc.ts';
import { bold, replyHTML } from '../ui/reply.ts';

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

describe('Round 5: the 64 KB cap holds for every agent text kept, written or read', () => {
  const big = 'a'.repeat(MAX_REPLY_CHARS + 5000);
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'specfit-cap-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('a chat line is cut when written, and its links held to 500', () => {
    appendChat(dir, 'c1', { role: 'agent', text: big, links: Array.from({ length: 900 }, (_, i) => `flow:a#n${i}`), at: '2026-01-01T00:00:00Z' });
    const [l] = readChat(dir, 'c1');
    expect(l!.text.endsWith('…(cut)')).toBe(true);
    expect(l!.text.length).toBeLessThan(MAX_REPLY_CHARS + 20);
    expect(l!.links!.length).toBe(500);
  });

  test('a chat line written by another hand is cut when read', () => {
    mkdirSync(join(dir, '.chat'), { recursive: true });
    const f = join(dir, '.chat', 'c2.jsonl');
    writeFileSync(f, `${JSON.stringify({ role: 'agent', text: big, links: Array.from({ length: 900 }, (_, i) => `flow:a#n${i}`), at: '2026-01-01T00:00:00Z' })}\n`);
    const [l] = readChat(dir, 'c2');
    expect(l!.text.endsWith('…(cut)')).toBe(true);
    expect(l!.links!.length).toBe(500);
  });

  test('a discussion say is cut when appended and when read; the appendix talk too', () => {
    const d = startDiscussion(dir, null);
    append(dir, d.id, { t: 'say', role: 'agent', text: big });
    const said = readDiscussion(dir, d.id)!.said;
    expect(said.at(-1)!.text.endsWith('…(cut)')).toBe(true);
    // Written by another hand: the file holds the whole text, the reader still cuts it.
    const f = join(dir, '.discuss', `${d.id}.jsonl`);
    writeFileSync(f, `${readFileSync(f, 'utf8')}${JSON.stringify({ t: 'say', role: 'agent', text: big })}\n`);
    expect(readDiscussion(dir, d.id)!.said.at(-1)!.text.length).toBeLessThan(MAX_REPLY_CHARS + 20);
  });
});

describe('Round 6 lows', () => {
  test('L2 the cut never splits an emoji', () => {
    const t = `${'a'.repeat(MAX_REPLY_CHARS - 1)}😀tail`;
    const cut = replyText(t);
    expect(cut.endsWith('…(cut)')).toBe(true);
    const body = cut.slice(0, -'…(cut)'.length);
    expect(body.at(-1)).toBe('a');
    expect(/[\uD800-\uDBFF]$/.test(body)).toBe(false);
  });

  test('L3 a 100 KB message from the person reads back whole; an agent line is still cut', () => {
    const dir = mkdtempSync(join(tmpdir(), 'specfit-cap-'));
    try {
      const mine = 'b'.repeat(100 * 1024);
      appendChat(dir, 'c3', { role: 'user', text: mine, at: '2026-01-01T00:00:00Z' });
      appendChat(dir, 'c3', { role: 'agent', text: mine, at: '2026-01-01T00:00:01Z' });
      const [u, a] = readChat(dir, 'c3');
      expect(u!.text).toBe(mine);
      expect(a!.text.endsWith('…(cut)')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('L4 bold counts what the reader sees: 390 Chinese characters and <>& inside ** are bold', () => {
    const inner = `${'字'.repeat(390)}<>&`;
    expect(replyHTML(`**${inner}**`, [])).toBe(`<p><b>${'字'.repeat(390)}&lt;&gt;&amp;</b></p>`);
    const t0 = performance.now();
    replyHTML('**a '.repeat(16 * 1024), []);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

test('L4 the one-pass bold reads as the old bold regex did (20,000 random lines)', () => {
  const old = (t: string) => t.replace(/(?<![\w*])\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*(?!\*)/g, '<b>$1</b>');
  const al = ['*', '*', '*', 'a', ' ', '\n', '字', '_', '1'];
  let seed = 7;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  for (let k = 0; k < 20_000; k++) {
    let t = '';
    for (let i = 1 + rand(30); i > 0; i--) t += al[rand(al.length)];
    expect(bold(t), JSON.stringify(t)).toBe(old(t));
  }
});

describe('Round 6 sec: what the agent writes is cut when kept and when read', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'specfit-cap-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const long = 'q'.repeat(10_000);

  test("a round's question, why and options", () => {
    const d = startDiscussion(dir, null);
    const opt = (key: string) => ({ key, label: long, consequence: long, cost: long, targets: [] });
    append(dir, d.id, { t: 'round', version: 0, questions: [{ id: 'A', title: long, question: long, why: long, targets: [], dependsOn: [], options: [opt('a'), opt('b')] }] });
    const q = readDiscussion(dir, d.id)!.decisions[0]!.question;
    for (const t of [q.title, q.question, q.why, q.options[0]!.label, q.options[0]!.consequence, q.options[0]!.cost!]) {
      expect(t.length).toBeLessThan(4096 + 20);
      expect(t.endsWith('…(cut)')).toBe(true);
    }
  });

  test('a chat line written by another hand: its steps and error detail', () => {
    mkdirSync(join(dir, '.chat'), { recursive: true });
    const steps = Array.from({ length: 100 }, (_, i) => `${i}${'s'.repeat(2000)}`);
    writeFileSync(join(dir, '.chat', 'c9.jsonl'), `${JSON.stringify({ role: 'agent', text: '', steps, error: { reason: 'agent', detail: long }, at: '2026-01-01T00:00:00Z' })}\n`);
    const [l] = readChat(dir, 'c9');
    expect(l!.steps!.length).toBe(40);
    expect(l!.steps!.every(s => s.length <= 401)).toBe(true);
    expect(l!.error!.detail.length).toBeLessThan(4096 + 20);
  });

  test("a piece's title and summary", () => {
    const pieces = parsePieces(`piece: a | ${long} | ${long}\npiece: b | B | the other`)!;
    expect(pieces[0]!.title.length).toBeLessThan(200 + 20);
    expect(pieces[0]!.summary.length).toBeLessThan(2000 + 20);
    expect(pieces[1]).toEqual({ id: 'b', title: 'B', summary: 'the other' });
  });

  test('one finder per set of targets: a new set links anew', () => {
    const text = 'see flow:main#a and flow:main#b';
    expect(replyHTML(text, ['flow:main#a'])).toContain('flow:main#a"');
    expect(replyHTML(text, ['flow:main#a'])).not.toContain('flow:main#b"');
    expect(replyHTML(text, ['flow:main#b'])).toContain('flow:main#b"');
    expect(replyHTML(text, ['flow:main#b'])).not.toContain('flow:main#a"');
  });
});
