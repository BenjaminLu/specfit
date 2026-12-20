// The readers that take text written by someone else (an agent's design.md and replies, imported and
// linked pages) are timed on text made to be slow: deep nesting, openers that never close, long runs, very
// many items. Each has 300 ms at 64 KB, and 2 s at the longest text it is ever given. None may throw.
// regex-time.test.ts holds single patterns to a limit; this holds whole readers, where the time is as
// often in recursion, padding or a library.
import { describe, expect, test } from 'bun:test';
import { MAX_WORKING_BYTES } from '../src/agent.ts';
import { asIsMarkdown, htmlToMarkdown, MAX_IMPORT_BYTES } from '../src/importer.ts';
import { withoutMarkers } from '../src/parse/comments.ts';
import { parseDoc } from '../src/parse/doc.ts';
import { MAX_REPLY_CHARS } from '../src/text-cap.ts';

const g = globalThis as unknown as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => {} };
g.matchMedia ??= () => ({ matches: false, addEventListener: () => {} });
const { blockHTML, inlineHTML, plainText } = await import('../ui/markdown.ts');
const { mdHTML } = await import('../ui/file-view.ts');
const { replyHTML } = await import('../ui/reply.ts');

const KB = 1024;
const AT_64 = 300;
const AT_CAP = 2000;

type Shape = (n: number) => string;
/** `unit` over and over, about n characters. */
const fill = (unit: string, n: number) => unit.repeat(Math.max(1, Math.floor(n / unit.length)));
const rep = (unit: string): Shape => n => fill(unit, n);
/** `unit(i)` for i = 0, 1, …, about n characters. */
const each = (unit: (i: number) => string, n: number) => {
  let out = '';
  for (let i = 0; out.length < n; i++) out += unit(i);
  return out;
};
const nest = (open: string, close: string): Shape => n => {
  const d = Math.max(1, Math.floor(n / (open.length + close.length)));
  return `${open.repeat(d)}x${close.repeat(d)}`;
};

/** The first size where `f` is over its time or throws; sizes grow, so nothing runs for minutes. */
function tooSlow(f: (s: string) => unknown, shape: Shape, cap: number): string | null {
  let before = 0;
  for (const n of [256, 300, 512, KB, 4 * KB, 16 * KB, 64 * KB, 256 * KB, 512 * KB, 1024 * KB, cap]) {
    // The steps between 256 KB and the cap are only for one that is slow by then.
    if (n > cap || (n > 256 * KB && n < cap && before < 100)) continue;
    const s = shape(n).slice(0, cap);
    const run = () => {
      // What the tests before this one left behind is not this reader's to clean up.
      if (n >= 256 * KB) Bun.gc(true);
      const t = performance.now();
      f(s);
      return performance.now() - t;
    };
    const limit = n <= 64 * KB ? AT_64 : AT_CAP;
    try {
      let ms = run();
      // Once more when over: a pause of the machine is not the reader's time.
      if (ms > limit && ms < limit * 3) ms = Math.min(ms, run());
      before = ms;
      if (ms > limit) return `${ms.toFixed(0)} ms at ${s.length} characters`;
    } catch (e) {
      return `threw at ${s.length} characters: ${String(e).slice(0, 60)}`;
    }
  }
  return null;
}

function gate(name: string, cap: number, f: (s: string) => unknown, shapes: Record<string, Shape>) {
  describe(name, () => {
    for (const [shape, make] of Object.entries(shapes)) test(shape, () => expect(tooSlow(f, make, cap)).toBeNull(), 60_000);
  });
}

// ---------------------------------------------------------------- Markdown

const inline: Record<string, Shape> = {
  'a run of stars': n => `a ${fill('*', n)}`,
  'a run of stars after a bracket': n => `(${fill('*', n)}`,
  'two runs of stars': n => `${fill('*', n / 2)}\n(${fill('*', n / 2)}`,
  'nested bold and italics': nest('**a *b ', ' c* d**'),
  'nested links': nest('[a ', '](x)'),
  'nested pictures': nest('![a ', '](x)'),
  'bold never closed': rep('**a '),
  'italics never closed': rep('*a '),
  'links never closed': rep('[a]('),
  'brackets': rep('['),
  'pictures never closed': rep('!['),
  'code never closed': rep('[`'),
  'runs of backticks, each longer': n => {
    let out = '';
    for (let i = 1; out.length < n; i++) out += `${'`'.repeat(i)} `;
    return out;
  },
  'a run of backticks': rep('`'),
  'open parentheses': n => `[a](${fill('(', n)}`,
  'a run of blanks': n => `a${fill(' ', n)}x`,
  'a run of blank lines': n => `a${fill('\n', n)}x`,
  'a title never closed': n => `[a](x ${fill('"a ', n)}`,
  'many real marks': rep('**a** *b* `c` [d](https://x.test) '),
  'backslashes': rep('\\'),
  'br never closed': rep('<br '),
};
const block: Record<string, Shape> = {
  ...inline,
  'nested quotes': rep('>'),
  'nested quotes, spaced': rep('> '),
  'quotes on many lines': rep('>\n'),
  'nested quotes on many lines': n => fill(`${'>'.repeat(40)} a\n`, n),
  'a table of many columns and rows': n => `${fill('|', n / 2)}\n-|-\n${fill('|\n', n / 2)}`,
  'a table of many columns': n => `${fill('a|', n / 2)}\n${fill('-|', n / 2)}`,
  'a table of many rows': n => `a|b\n-|-\n${fill('a|b\n', n)}`,
  'many small tables': rep('a|b\n-|-\na|b\n\n'),
  'many divider rows': rep('-|-\n'),
  'a list, deeper each line': n => {
    let out = '';
    for (let i = 0; out.length < n; i++) out += `${' '.repeat(i % 400)}- x\n`;
    return out;
  },
  'a list of many items': rep('- a\n'),
  'a long list item': n => `- a\n${fill('b\n', n)}`,
  'dashes and blanks': n => `${fill('- ', n)}x`,
  'fences': rep('```\n'),
};
const markers: Record<string, Shape> = {
  'comment markers never closed, one line': rep('x <!-- @sf-comment '),
  'both markers never closed, one line': rep('x <!-- @sf-comment --> <!-- @sf-question '),
  'comment markers closed, one line': rep('x <!-- @sf-comment -->a<!-- /@sf-comment -->'),
  'closing markers': rep('<!-- /@sf-comment -->'),
  'comment markers never closed, many lines': rep('<!-- @sf-comment id=c1 -->\n'),
  'an @id line that never ends': n => `<!-- @id ${fill('a -->', n)}x`,
};
const headings: Record<string, Shape> = {
  'headings': rep('# a\n'),
  'a heading of hashes': rep('# '),
  'a heading of blanks': n => `# a${fill(' ', n)}b`,
};

gate('inlineHTML', MAX_WORKING_BYTES, inlineHTML, inline);
gate('plainText', MAX_WORKING_BYTES, plainText, { ...inline, 'list marks on blank lines': rep(' \n'), 'list marks': rep('- ') });
gate('blockHTML', MAX_WORKING_BYTES, blockHTML, block);
// A file of the design is shown up to 2 MB (src/files.ts).
gate('mdHTML', MAX_IMPORT_BYTES, mdHTML, { ...block, ...markers, ...headings });
gate('replyHTML', MAX_REPLY_CHARS, s => replyHTML(s, ['flow:a#b', 'flow:a#b.c']), { ...block, 'targets': rep('flow:a#b '), 'targets never closed': rep('flow:'), 'a long target': n => `flow:a#b${fill('.c', n)}` });
gate('withoutMarkers', MAX_IMPORT_BYTES, withoutMarkers, { ...markers, 'fences': rep('```\n'), 'a run of blanks': rep(' ') });

// The shapes above are the ones someone thought of. These are every two pieces of Markdown put together:
// over and over, one after the other, and one at the end of a line before the other.
const PIECES = ['[', ']', '(', ')', '](', '[a](', '[](', '[a](<', '[a](x', '![', '**', '*', '`', '``', '\\', '<', '<br', '"', ' ', '  ', '\n', '|', '-', '- ', '> ', '>', '1. ', '1', '#', 'a', '```\n', '(a)', '|-', ' "', ':-', '<!-- @sf-comment '];
describe('every two pieces', () => {
  const readers: Record<string, (s: string) => unknown> = { inlineHTML, plainText, blockHTML, mdHTML, replyHTML: s => replyHTML(s, ['flow:a#b']), withoutMarkers };
  for (const [name, f] of Object.entries(readers)) {
    test(name, () => {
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

// ---------------------------------------------------------------- design.md

const inBlock = (kind: string, body: Shape): Shape => n => `# T\n\n\`\`\`${kind} id=f\n${body(n - 40)}\n\`\`\`\n`;
const flow = (line: Shape): Shape => inBlock('flow', n => `flowchart TD\n${line(n)}`);
const seq = (line: Shape): Shape => inBlock('sequence', n => `sequenceDiagram\n${line(n)}`);
const erd = (body: Shape): Shape => inBlock('erd', body);
const api = (body: Shape): Shape => inBlock('openapi', body);

gate('parseDoc', MAX_WORKING_BYTES, parseDoc, {
  ...markers,
  ...headings,
  'question markers never closed': rep('<!-- @sf-question id=c1\n'),
  '@id lines': rep('<!-- @id a -->\npara\n\n'),
  'html comments never closed': rep('<!--\n'),
  'fences': rep('```\n'),
  'fences with an id': rep('```flow id=a\n'),
  'flow: an edge with many ends of a label': flow(n => `a[${fill(']-->b[', n)}x`),
  'flow: a label of closing brackets': flow(n => `a[${fill(']', n)}x`),
  'flow: many long edges': flow(n => fill(`a[${']-->b['.repeat(300)}x]\n`, n)),
  'flow: a run of blanks': flow(n => `a${fill(' ', n)}-->`),
  'flow: the same edge': flow(rep('a-->b\n')),
  'flow: many nodes': flow(n => each(i => `n${i}-->n${i + 1}\n`, n)),
  'sequence: a run of blanks': seq(n => `A->>B${fill(' ', n)}x`),
  'sequence: dashes': seq(n => `A${fill('-', n)}x`),
  'sequence: nested alt': seq(rep('alt a\n')),
  'sequence: many messages': seq(rep('A->>B: x\n')),
  'erd: many refs': erd(n => `Table a {\n id int\n}\nTable b {\n${each(i => ` f${i} int\n`, n * 0.35)}}\n${each(i => `Ref: b.f${i} > a.id\n`, n * 0.55)}`),
  'erd: many inline refs': erd(n => `Table a {\n id int\n}\nTable b {\n${each(i => ` f${i} int [ref: > a.id]\n`, n)}}`),
  'erd: many diagrams of many refs': n => `# T\n\n${each(b => inBlock('erd', () => `Table a {\n id int\n}\nTable b {\n${Array.from({ length: 480 }, (_, i) => ` f${i} int [ref: > a.id]\n`).join('')}}`)(0).replace('# T\n\n', '').replace('id=f', `id=f${b}`), n)}`,
  'erd: many tables': erd(n => each(i => `Table t${i} {\n id int\n}\n`, n)),
  'erd: many fields': erd(n => `Table a {\n${each(i => ` f${i} int\n`, n)}}`),
  'erd: many enums': erd(n => each(i => `Enum e${i} {\n a\n}\n`, n)),
  'erd: brackets': erd(n => `Table a {\n id int ${fill('[', n)}\n}`),
  'erd: parentheses': erd(n => `Table a {\n id int ${fill('(', n)}\n}`),
  'erd: open tables': erd(rep('Table a {')),
  'erd: comments never closed': erd(rep('/*')),
  'erd: quotes': erd(rep("'")),
  'erd: indexes': erd(n => `Table a {\n id int\n indexes {\n${fill('  (id)\n', n)} }\n}`),
  'yaml: many keys': api(n => each(i => `k${i}: 1\n`, n)),
  'yaml: many keys on one line': api(n => `a: {${each(i => `k${i}: 1,`, n)}}`),
  'yaml: many anchors': api(n => each(i => `k${i}: &a${i} 1\n`, n)),
  'yaml: many aliases': api(n => `a: &a 1\nb:\n${fill(' - *a\n', n)}`),
  'yaml: many anchors and aliases': api(n => each(i => `k${i}: &a${i} 1\nj${i}: *a${i}\n`, n)),
  'yaml: nested lists': api(n => `a: ${fill('[', n)}`),
  'yaml: nested maps': api(n => `a: ${fill('{a: ', n)}`),
  'yaml: a list of lists': api(rep('- ')),
  'yaml: deeper each line': api(n => each(i => `${' '.repeat(i)}a:\n`, n)),
  'yaml: a quote never closed': api(n => `a: "${fill('\\\\', n)}`),
  'yaml: a run of blanks': api(n => `a: b${fill(' ', n)}x`),
  'yaml: many errors': api(rep('a: b: c\n')),
  'yaml: many paths': api(n => `paths:\n${each(i => `  /a${i}:\n    get:\n      operationId: o${i}\n`, n)}`),
});
gate('asIsMarkdown', MAX_WORKING_BYTES, s => {
  try {
    asIsMarkdown('a.md', s);
  } catch (e) {
    // The renamed ids may make it longer than a design may be: that is its answer.
    if (!/longer than/.test(String(e))) throw e;
  }
}, { ...markers, ...headings, 'unsafe ids': rep('<!-- @id < -->\na\n\n') });

// ---------------------------------------------------------------- HTML

const blanks = [' ', '\t', '\n', '\u00a0', '&nbsp;', '&nbsp', '&#160', '&emsp;', '&#9;', '&#13;', '\u2003', ' &nbsp;'];
const split: Shape = n => `<p>${fill(`${'\u00a0'.repeat(999)}<!---->`, n)}x</p>`;
gate('htmlToMarkdown', MAX_IMPORT_BYTES, htmlToMarkdown, {
  ...Object.fromEntries(blanks.flatMap(b => (['p', 'pre', 'td'] as const).map(t => [`a run of ${JSON.stringify(b)} in <${t}>`, (n: number) => `${t === 'td' ? '<table><tr>' : ''}<${t}>a${fill(b, n)}x</${t}>`] as const))),
  'a run of blanks split by comments': split,
  'a run of blanks split by empty tags': n => `<p>${fill(`${'\u00a0'.repeat(900)}<b></b>`, n)}x</p>`,
  'many runs of blanks': n => `<p>${fill(`${'\u00a0'.repeat(1000)}x`, n)}</p>`,
  'nested tables': nest('<table><tr><td>', '</td></tr></table>'),
  'nested tables never closed': n => `${fill('<table><tr><td>', n)}x`,
  'nested tables with text at each level': nest('<table><tr><td>a | b</td><td>', '</td></tr></table>'),
  'a table of many columns and rows': n => `<table><tr>${fill('<td>a', n / 2)}</tr>${fill('<tr><td>a', n / 2)}</table>`,
  'a table of many rows': n => `<table>${fill('<tr><td>a</td><td>b</td></tr>', n)}</table>`,
  'a table of many columns': n => `<table><tr>${fill('<td>a', n)}</table>`,
  'an ordered list of many items': n => `<ol>${fill('<li>a', n)}</ol>`,
  'an unordered list of many items': n => `<ul>${fill('<li>a</li>', n)}</ul>`,
  'nested lists': nest('<ul><li>', '</li></ul>'),
  'nested lists, many lines at the bottom': n => `${'<ul><li>'.repeat(Math.min(200, Math.ceil(n / 64)))}${fill('a<br>', n)}`,
  'nested quotes': nest('<blockquote>', '</blockquote>'),
  'nested quotes, many lines at the bottom': n => `${'<blockquote>'.repeat(Math.min(200, Math.ceil(n / 64)))}${fill('a<br>', n)}`,
  'nested div': nest('<div>', '</div>'),
  'nested div, text at each level': nest('<div>a', '</div>'),
  'nested span': nest('<span>', '</span>'),
  'nested bold never closed': n => `${fill('<b>', n)}x`,
  'bold never closed, then many paragraphs': n => `<p>${each(i => `<b id=a${i}>`, Math.min(n / 2, 600))}</p>${fill('<p>x</p>', n)}`,
  'bold with an id each, never closed': n => `${each(i => `<b id=${i}>`, n)}x`,
  'every style never closed, then many paragraphs': n => `<p>${'<b><i><u><s><big><small><tt><em><strong><code><font>'.repeat(3)}</p>${fill('<p>x</p>', n)}`,
  'nested div and p': n => fill('<div><p>', n),
  'nested span, then closing tags of another': n => `${fill('<span>', n / 2)}x${fill('</b>', n / 2)}`,
  'bold around div, closed inside out': rep('<b><div>x</b>'),
  'nested em and strong': nest('<em><strong>a', '</strong></em>'),
  'nested pre': nest('<pre>', '</pre>'),
  'many paragraphs': rep('<p>a</p>'),
  'many paragraphs of inline marks': rep('<p>a <b>b</b> <i>c</i> <code>d</code></p>'),
  'many links': rep('<a href="https://x.test/a">a</a> '),
  'many br': rep('a<br>'),
  'many empty tags': rep('<i> </i>'),
  'many comments never closed': rep('<!--'),
  'many open tags': rep('<a '),
  'a tag of many attributes': n => `<a ${each(i => `b${i}=1 `, n)}>x</a>`,
  'less-than signs': rep('<'),
  'ampersands': rep('&'),
  'stars': rep('*'),
  'backticks in code': n => `<code>${fill('`a', n)}</code>`,
  'runs of backticks in code, each longer': n => `<code>${inline['runs of backticks, each longer']!(n)}</code>`,
  'backticks in pre': n => `<pre>${fill('` ', n)}</pre>`,
  'fences in pre code': n => `<pre><code>${fill('```\n', n)}</code></pre>`,
  'blanks in an address': n => `<a href="${fill(' ', n)}x">a</a>`,
});
