// The one-pass readers that replaced patterns which slowed down on long text (tests/regex-time.test.ts)
// read ordinary text the same as the patterns did. Each is compared with the pattern it replaced on
// the fixtures and on seeded random text built from the characters that matter to it.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathParams } from '../src/check.ts';
import { isBase64 } from '../src/confluence.ts';
import { stripMarkers } from '../src/export/clean.ts';
import { parentPart } from '../src/export/handoff.ts';
import { atxHeading, looseHeading } from '../src/parse/heading.ts';
import { pieceLine } from '../src/scope.ts';
import { dropEnd, dropLineEndBlanks, dropStart, isBlank, isNewline } from '../src/text.ts';
import { addressAt, inlineHTML, plainText } from '../ui/markdown.ts';
import { esc } from '../ui/util.ts';

/** Random strings of up to `max` pieces from `alphabet`, the same every run. */
function* texts(alphabet: string[], count: number, max: number, seed: number) {
  let s = seed;
  const rand = (n: number) => ((s = (s * 1103515245 + 12345) % 2147483648), s % n);
  for (let k = 0; k < count; k++) {
    let t = '';
    for (let i = rand(max + 1); i > 0; i--) t += alphabet[rand(alphabet.length)];
    yield t;
  }
}

/** Every input where `a` and `b` differ, the first few. */
function differ<T>(inputs: Iterable<string>, a: (s: string) => T, b: (s: string) => T) {
  const out: { input: string; old: T; now: T }[] = [];
  for (const s of inputs) {
    const x = a(s);
    const y = b(s);
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ input: s, old: x, now: y });
    if (out.length >= 5) break;
  }
  return out;
}

const fixtures: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.md')) fixtures.push(readFileSync(p, 'utf8'));
  }
};
walk(join(import.meta.dir, '..', 'fixtures'));
const fixtureLines = fixtures.flatMap(t => t.split('\n'));
const fixtureParas = fixtures.flatMap(t => t.split(/\n\n+/));

test("a link's address", () => {
  const OLD = /\(\s*<?((?:[^\s()<>]|\([^\s()]*\))*)>?(?:\s+"[^"]*")?\s*\)/y;
  const old = (s: string) => {
    OLD.lastIndex = 0;
    const m = OLD.exec(s);
    return m && { href: m[1]!, end: m[0].length };
  };
  function* inputs() {
    for (const t of texts(['(', ')', '<', '>', ' ', '\n', '"', 'a', '\u00a0', ']'], 40_000, 12, 11)) yield `(${t})`;
  }
  expect(differ(inputs(), old, s => addressAt(s, 0))).toEqual([]);
});

describe('headings', () => {
  const OLD_ATX = /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  const OLD_LOOSE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  const atx = (s: string) => ((m: RegExpExecArray | null) => (m ? [m[1]!.length, m[2] ?? ''] : null))(OLD_ATX.exec(s));
  const loose = (s: string) => ((m: RegExpExecArray | null) => (m ? [m[1], m[2]] : null))(OLD_LOOSE.exec(s));
  const alphabet = ['#', '#', '#', ' ', '\t', 'a', '\n', '\r', '\u00a0', '\u2028', 'b'];
  const inputs = () => [...fixtureLines, ...texts(alphabet, 40000, 20, 3)];
  test('design.md reads a heading as before', () => expect(differ(inputs(), atx, s => ((h) => (h ? [h.depth, h.text] : null))(atxHeading(s)))).toEqual([]));
  test('the pages read a heading as before', () => expect(differ(inputs(), loose, s => ((h) => (h ? [h.marks, h.text] : null))(looseHeading(s)))).toEqual([]));
});

describe('scope pieces', () => {
  const OLD = /^\s*[-*]?\s*piece:\s*([a-z0-9-]{1,40})\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*$/;
  const prefixes = [' ', '', '- ', '* ', ' -', '*'];
  const inputs = function* () {
    let i = 0;
    for (const tail of texts([' ', '\t', '\r', '\u2028', '|', '|', 'a', 'b', '-', '*', 'X', '\u00a0', '字'], 40000, 12, 17)) {
      yield `${prefixes[i % 6]}piece:${[' ', '', '  '][i % 3]}${['a', 'ab-1', 'X', ''][i % 4]}${tail}`;
      i++;
    }
  };
  test('a piece line reads as before', () =>
    expect(differ(inputs(), s => ((m) => (m ? [m[1], m[2], m[3]] : null))(OLD.exec(s)), s => ((p) => (p ? [p.id, p.title, p.summary] : null))(pieceLine(s)))).toEqual([]));
});

describe('markers, paths, addresses', () => {
  test('stray markers go as before', () => {
    const OLD = /[ \t]*<!-- @sf-(comment|question)\b[\s\S]*?<!-- \/@sf-\1 -->|[ \t]*<!-- \/?@sf-(?:comment|question)\b[\s\S]*?-->/g;
    const parts = ['<!-- @sf-comment ', '<!-- @sf-question', '<!-- /@sf-comment -->', '<!-- /@sf-question -->', '<!-- /@sf-comment', '-->', ' ', '\t', 'x', '\n', '<!-- @sf-commentary', '-'];
    expect(differ([...fixtureParas, ...texts(parts, 40000, 10, 11)], s => s.replace(OLD, ''), stripMarkers)).toEqual([]);
  });
  test("a path's {names} as before", () => expect(differ(texts(['{', '}', 'a', '/'], 40000, 20, 5), s => [...s.matchAll(/\{([^}]+)\}/g)].map(m => m[1]), pathParams)).toEqual([]));
  test("a target's parent as before", () => expect(differ(texts(['#', '.', '@', 'a', 'b'], 40000, 16, 9), s => /^(.*#[^.@]+)[.@][^#]*$/.exec(s)?.[1], parentPart)).toEqual([]));
  test('base64 as before', () => expect(differ(texts(['A', '9', '+', '/', '=', ' ', '\n', '!', '\t'], 40000, 12, 9), s => /^[A-Za-z0-9+/\s]+=*\s*$/.test(s), isBase64)).toEqual([]));
});

describe('trims', () => {
  const alphabet = ['\n', '\n', ' ', '\t', 'a', '-', '.', '\r', '1', '\u00a0', '字'];
  const inputs = () => texts(alphabet, 40000, 14, 21);
  test.each([
    ['trailing newlines', (s: string) => s.replace(/\n+$/, ''), (s: string) => dropEnd(s, isNewline)],
    ['leading newlines and trailing blanks', (s: string) => s.replace(/^\n+|\s+$/g, ''), (s: string) => dropStart(s, isNewline).trimEnd()],
    ['blanks at each line end', (s: string) => s.replace(/[ \t]+$/gm, ''), (s: string) => dropLineEndBlanks(s)],
    ['what an @id line ends with', (s: string) => /[ \t]*\r?\n?$/.exec(s)![0], (s: string) => s.slice(dropEnd(s.replace(/\r?\n?$/, ''), isBlank).length)],
  ] as const)('%s as before', (_name, old, now) => expect(differ(inputs(), old, now)).toEqual([]));
});

describe('inline Markdown', () => {
  // The pattern the scan replaced, and what inlineHTML and plainText made with it.
  const PUNCT = '[!-/:-@\\[-`{-~]';
  const URL_PART = '\\(\\s*<?((?:[^\\s()<>]|\\([^\\s()]*\\))*)>?(?:\\s+"[^"]*")?\\s*\\)';
  const LABEL = '((?:\\\\.|`[^`]*`|[^\\]\\\\`])*)';
  const INLINE = new RegExp(
    [`\\\\(${PUNCT})`, '(`+)(?!`)(.+?)(?<!`)\\2(?!`)', `!\\[${LABEL}\\]${URL_PART}`, `\\[${LABEL}\\]${URL_PART}`, '\\*\\*(?=\\S)(.+?)(?<=\\S)\\*\\*(?!\\*)', '(?<![\\w*])\\*(?=[^\\s*])(.+?)(?<=[^\\s*])\\*(?![\\w*])', '(<br\\s*/?>| {2,}\\n)'].join('|'),
    'gs',
  );
  const link = (href: string, html: string) => (/^(https?:\/\/|mailto:)/i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html);
  const oldInline = (text: string): string => {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(INLINE)) {
      out += esc(text.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1] !== undefined) out += esc(m[1]);
      else if (m[3] !== undefined) out += `<code>${esc(m[3].replace(/^ (.*\S.*) $/s, '$1'))}</code>`;
      else if (m[5] !== undefined) out += link(m[5], `${oldInline(m[4]!) || esc(m[5])}`);
      else if (m[7] !== undefined) out += link(m[7], oldInline(m[6]!));
      else if (m[8] !== undefined) out += `<b>${oldInline(m[8])}</b>`;
      else if (m[9] !== undefined) out += `<em>${oldInline(m[9])}</em>`;
      else out += '<br>';
    }
    return out + esc(text.slice(last));
  };
  const oldPlain = (text: string): string =>
    text
      .replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/gm, '')
      .replace(INLINE, (_m, ch, _t, code, alt, _s, label, _h, bold, em) => ch ?? code ?? (alt !== undefined ? oldPlain(alt) : label !== undefined ? oldPlain(label) : bold !== undefined ? oldPlain(bold) : em !== undefined ? oldPlain(em) : ' '));

  const marks = ['*', '**', '***', '`', '``', '[', ']', '(', ')', '](', '](x "t")', '](<a>)', ' "', '\\]', '\\`', '((', ' ', '  ', '\n', '\t', 'a', '字', '|', '-', ':', '#', '<br>', '<br/>', '<br >', '\\', '"', 'http://x', '>', '1.', '_', '!'];
  const inputs = () => [...fixtureParas, ...texts(marks, 30000, 26, 13)];
  test('inlineHTML reads as before', () => expect(differ(inputs(), oldInline, inlineHTML)).toEqual([]));
  test('plainText reads as before', () => expect(differ(inputs(), oldPlain, plainText)).toEqual([]));
  test('list marks go as before', () =>
    expect(differ(texts([' ', '\n', '\r', '\u2028', '-', '*', '+', '>', '1', '2', '.', ')', 'a', '\t', '\u00a0'], 30000, 14, 19), oldPlain, plainText)).toEqual([]));
});
