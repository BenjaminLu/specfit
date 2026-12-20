// Every regex in src/ and ui/, each literal and each `new RegExp(…)`, is run against adversarial text of about 16 KB: runs of one
// character, of pairs, and of each after a prefix that leads a pattern on (a heading mark, a piece line,
// a marker, a link). None may take longer than 50 ms. Much of the text Specfit reads is written by
// someone else (an agent's design.md and replies, imported pages), so a pattern that backtracks without
// bound is a way to hang the server or the page. A regex only ever run on bounded input goes in ALLOW,
// with that bound, the length it is tried at instead, and the reason. entry-time.test.ts times whole readers.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dir, '..');
const N = 16 * 1024;
const LIMIT_MS = 50;
// Each text is tried at 1 KB first; only one that takes a noticeable time there (a pattern that grows
// with the square of the text takes 1/256 of its 16 KB time) is tried again at 16 KB. This keeps the test
// to seconds.
const SMALL = 1024;
const SCREEN_MS = 0.15;

/** `file /source's start`: the longest text it is ever run on, and why. */
const ALLOW: Record<string, { max: number; why: string }> = {
  'src/parse/mermaid-flow.ts ^([A-Za-z_][\\w-]*)': { max: 2000, why: 'parseFlow refuses a longer line (MAX_LINE)' },
};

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

interface Pattern {
  where: string;
  source: string;
  flags: string;
  max: number;
}

/** Every regex literal and `new RegExp(…)` of a file, found by the TypeScript parser. */
function patternsOf(file: string): Pattern[] {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const name = relative(ROOT, file);
  const consts = new Map<string, ts.Expression>();
  const out: Pattern[] = [];
  /** The text an expression stands for; a part known only when it runs is `m4`, a plain word. */
  const textOf = (e: ts.Expression): string => {
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) return textOf(e.expression);
    if (ts.isRegularExpressionLiteral(e)) return e.text.slice(1, e.text.lastIndexOf('/'));
    if (ts.isIdentifier(e) && consts.has(e.text)) return textOf(consts.get(e.text)!);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return textOf(e.left) + textOf(e.right);
    if (ts.isPropertyAccessExpression(e) && e.name.text === 'source') return textOf(e.expression);
    if (ts.isTaggedTemplateExpression(e)) {
      const raw = (n: ts.TemplateLiteralLikeNode) => n.rawText ?? n.text;
      const t = e.template;
      return ts.isNoSubstitutionTemplateLiteral(t) ? raw(t) : raw(t.head) + t.templateSpans.map(x => textOf(x.expression) + raw(x.literal)).join('');
    }
    if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map(x => textOf(x.expression) + x.literal.text).join('');
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'join' && ts.isArrayLiteralExpression(e.expression.expression)) {
      return e.expression.expression.elements.map(textOf).join(e.arguments[0] ? textOf(e.arguments[0]) : ',');
    }
    return 'm4';
  };
  const add = (n: ts.Node, source: string, flags: string) => {
    const bound = Object.entries(ALLOW).find(([k]) => `${name} ${source}`.startsWith(k))?.[1];
    out.push({ where: `${name}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} /${source}/`, source, flags, max: bound?.max ?? N });
  };
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && n.parent.flags & ts.NodeFlags.Const) consts.set(n.name.text, n.initializer);
    if (ts.isRegularExpressionLiteral(n)) add(n, textOf(n), n.text.slice(n.text.lastIndexOf('/') + 1));
    if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && n.expression.getText() === 'RegExp') {
      const [source, flags] = n.arguments ?? [];
      add(n, source ? textOf(source) : '', flags ? textOf(flags).replace(/[^dgimsuvy]/g, '') : '');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const BASE = [' ', '\t', '\n', 'a', '-', '*', '`', '#', '|', ':', '.', '_', '/', '(', ')', '[', ']', '<', '>', '"', "'", '\\', '@', ',', '!', '=', '1', '{', '}', '&', ';', 'é', '+', '~', '%'];
const LEADS = ['', ' ', 'a', '(', '(<', '"', '# a', '## a', 'piece: a | ', 'piece: a | b | ', '- ', '| a', '**a', '*a', '`a', '[a', '[a](x', '[a](x "', '<a', '<!-- @sf-comment ', '<!-- @id ', 'a:', 'a->b', 'Note over a', '{', 'flow:a#', 'http://a', '> ', '1. ', 'a[', 'a[]-->b[', '<p><strong>1', 'no ', '"type":"result"', '<a href="', '%% @id ', '```'];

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
  // The lead again and again, each with some of what may follow it: an opener that is tried at every one.
  for (const lead of LEADS.slice(1))
    for (const f of ['', ' ', 'a', '-', '*', '`', '|', '[', ']', '(', '.', ':', '\n', '1', ' x']) yield `${(lead + f).repeat(Math.ceil(N / (lead.length + f.length)))}\u0001`;
}

test('no regex in src/ or ui/ takes over 50 ms on 16 KB of adversarial text', () => {
  const slow: string[] = [];
  let tried = 0;
  let built = 0;
  for (const { where, source, flags, max } of files.flatMap(patternsOf)) {
    const re = new RegExp(source, `${flags.replace(/[gy]/g, '')}g`);
    tried++;
    if (source.includes('m4')) built++;
    const time = (s: string) => {
      const t = performance.now();
      s.replace(re, '');
      return performance.now() - t;
    };
    // The same texts at each size, in step; a slow one grows through the sizes, stopping as soon
    // as it is over the limit (a pattern cubic in the text would run for minutes at 16 KB).
    const sizes = [SMALL, 2048, 4096, 8192, N].filter(n => n <= max).map(n => texts(source, n));
    let bad = '';
    for (const s of sizes[0]!) {
      const larger = sizes.slice(1).map(g => g.next().value!);
      if (bad || time(s) < SCREEN_MS) continue;
      for (const l of larger.length ? larger : [s]) {
        // Once more when over: a pause of the machine is not the pattern's time.
        const ms = time(l) > LIMIT_MS ? time(l) : 0;
        if (ms > LIMIT_MS) {
          bad = `${ms.toFixed(0)} ms at ${l.length} chars: ${where} on ${JSON.stringify(l.slice(0, 14))}…`;
          break;
        }
      }
    }
    if (bad) slow.push(bad);
  }
  expect(tried).toBeGreaterThan(200);
  expect(built).toBeGreaterThan(0);
  expect(slow).toEqual([]);
}, 600_000);
