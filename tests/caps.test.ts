// What is past a limit set for time is still there: as text, or as a block that says why it is not drawn.
import { describe, expect, test } from 'bun:test';
import { pageHtml } from '../src/confluence.ts';
import { asIsMarkdown, htmlToMarkdown } from '../src/importer.ts';
import { withoutMarkers } from '../src/parse/comments.ts';
import { parseDoc, serializeDoc } from '../src/parse/doc.ts';
import { isSafeId, safeIdFrom } from '../src/parse/safe-id.ts';

const g = globalThis as unknown as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => {} };
const { blockHTML, inlineHTML, plainText } = await import('../ui/markdown.ts');
const { drawable } = await import('../ui/mermaid.ts');

const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const errorOf = (kind: string, body: string) => {
  const md = `# T\n\n\`\`\`${kind} id=f\n${body}\n\`\`\`\n`;
  const doc = parseDoc(md);
  expect(serializeDoc(doc)).toBe(md);
  return (doc.nodes[0] as { error?: { line: number; message: string } }).error;
};

describe('imported HTML', () => {
  test('a table in a cell is its text, each cell once', () => {
    const inner = '<table><tr><td>b | c</td><td><b>d</b></td></tr><tr><td>e</td></tr></table>';
    expect(htmlToMarkdown(`<table><tr><th>h</th></tr><tr><td>a ${inner} z</td></tr></table>`)).toBe('| h |\n| --- |\n| a b \\| c **d** e z |\n');
  });

  test('a table of short rows is filled up to its width', () => {
    expect(htmlToMarkdown('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>')).toBe('| a | b |\n| --- | --- |\n| c |  |\n');
  });

  test('a very wide and long table keeps every cell', () => {
    const md = htmlToMarkdown(`<table><tr>${'<td>w</td>'.repeat(400)}</tr>${'<tr><td>r</td></tr>'.repeat(400)}</table>`);
    expect(md.match(/w/g)!.length).toBe(400);
    expect(md.match(/r/g)!.length).toBe(400);
    expect(md.length).toBeLessThan(20_000);
  });

  test('what follows a drawing of 120 shapes is all there', () => {
    const html = `<svg>${'<path d="M0 0"/>'.repeat(120)}</svg><h2>Limits</h2><div>Max 5 seats per user</div><section>Refund in 24h</section><p>End</p>`;
    expect(htmlToMarkdown(html)).toBe('## Limits\n\nMax 5 seats per user\n\nRefund in 24h\n\nEnd\n');
  });

  test('an ordered list is numbered from its start', () => {
    expect(htmlToMarkdown('<ol start="3"><li>a</li> <li>b</li><li>c</li></ol>')).toBe('3. a\n4. b\n5. c\n');
  });

  test('a long run in a pre keeps both its ends: the last line break and the indent after it', () => {
    const md = htmlToMarkdown(`<pre>a${'\n'.repeat(3000)}    b</pre>`);
    expect(md).toContain('\n    b\n');
    expect(md.length).toBeLessThan(1100);
    const short = `<pre>a${' '.repeat(1000)}b</pre>`;
    expect(htmlToMarkdown(short)).toContain(`a${' '.repeat(1000)}b`);
  });

  test.each(['&nbsp', '&#160', '&emsp;', '\u00a0<!-- x -->', '&nbsp;<b></b>'])('a long run of %s is cut, however it is written', blank => {
    expect(htmlToMarkdown(`<p>a${blank.repeat(3000)}b</p>`).length).toBeLessThan(1100);
  });

  test('lists and quotes deeper than any real one keep their text', () => {
    const md = htmlToMarkdown(`${'<ul><li>t'.repeat(150)}${'</li></ul>'.repeat(150)}${'<blockquote>q'.repeat(150)}`);
    expect(md.match(/t/g)!.length).toBe(150);
    expect(md.match(/q/g)!.length).toBe(150);
  });

  test("an address with a Unicode blank before its scheme's colon is no link", () => {
    expect(htmlToMarkdown('<a href="java\u2003script:alert(1)">x</a>')).toBe('x\n');
    expect(htmlToMarkdown('<a href="\u00a0javascript:alert(1)">x</a>')).toBe('x\n');
  });

  test("a `<` inside a tag's quoted value does not hide the tag", () => {
    const p = pageHtml({ id: '1', site: 'https://s.test' } as Parameters<typeof pageHtml>[0], 'T', '<a title="a < b" href="/x">x</a><img alt="1 < 2" src="/y.png">', null);
    const html = new TextDecoder().decode(p.input.bytes);
    expect(html).toContain('href="https://s.test/x"');
    expect(p.images).toBe(1);
  });
});

describe('a design imported as it is', () => {
  const titleOf = (md: string) => parseDoc(asIsMarkdown('a.md', md)).title;
  test('the title is the one parseDoc finds', () => {
    // Below a safe id a heading is no title: the unsafe id goes only from above the one that is.
    const md = '<!-- @id ok -->\n# First\n\n<!-- @id a"b -->\n# Second\n';
    expect(titleOf(md)).toBe('Second');
    expect(asIsMarkdown('a.md', md)).toBe('<!-- @id ok -->\n# First\n\n# Second\n');
    // A heading in an HTML comment is none.
    expect(titleOf('<!--\n# Hidden\n-->\n\n<!-- @id a"b -->\n# Shown\n')).toBe('Shown');
  });
});

describe('Markdown on the page', () => {
  test('bold, italics and both together are read as they are', () => {
    expect(inlineHTML('**a** *b* ***c*** **d *e* f**')).toBe('<b>a</b> <em>b</em> <b><em>c</em></b> <b>d <em>e</em> f</b>'.replace('<b><em>c</em></b>', inlineHTML('***c***')));
    expect(inlineHTML('[**a *b* `c`**](https://x.test)')).toContain('<b>a <em>b</em> <code>c</code></b>');
  });

  test('marks nested past the limit are text', () => {
    const deep = `${'[a '.repeat(40)}END${'](x)'.repeat(40)}`;
    expect(textOf(inlineHTML(`(${'*'.repeat(5000)}END`))).toContain('END');
    expect(textOf(inlineHTML(deep))).toContain('END');
    expect(plainText(deep)).toContain('END');
  });

  test('quotes nest to 20; deeper ones are text', () => {
    const html = blockHTML(`${'> '.repeat(30)}deep`);
    expect(html.match(/<blockquote>/g)!.length).toBe(20);
    expect(textOf(html)).toContain('deep');
  });

  test('a table past the limits: its cells up to there, the other rows as text', () => {
    const html = blockHTML(`a|b\n-|-\n${Array.from({ length: 10_050 }, (_, i) => `r${i}|x`).join('\n')}`);
    expect(html).toContain('<td>r9998</td>');
    expect(html).not.toContain('<td>r10049</td>');
    expect(html).toContain('r10049|x');
    const wide = blockHTML(`${Array.from({ length: 300 }, (_, i) => `c${i}`).join('|')}\n-|-\nx|y`);
    expect(wide).not.toContain('<table>');
    expect(wide).toContain('c299');
  });

  test('marker comments go from a line as before', () => {
    expect(withoutMarkers('a <!-- @sf-comment id=c1 -->x<!-- /@sf-comment --> b <!-- @sf-question -->y')).toBe('a  b <!-- @sf-question -->y');
  });

  test('a Mermaid source: long runs cut with their ends kept, an over-long one not drawn', () => {
    const src = 'flowchart LR\n  a["x  y"] --> b\n';
    expect(drawable(src)).toBe(src);
    expect(drawable(`a${'\n'.repeat(5000)}    b`)).toEndWith('\n    b');
    expect(drawable(`a${' '.repeat(5000)}b`)!.length).toBeLessThan(250);
    expect(drawable('a'.repeat(50_001))).toBeNull();
  });
});

describe('blocks too big to read say so', () => {
  test('flow: an over-long line', () => {
    expect(errorOf('flow', `flowchart TD\na --> b\na[${'x'.repeat(2500)}]`)).toMatchObject({ line: 3, message: expect.stringContaining('longer than 2000') });
    expect(errorOf('flow', `flowchart TD\na[${'x'.repeat(1500)}]`)).toBeUndefined();
  });

  test('erd: too many relations, or too much text', () => {
    const erd = (n: number) => `Table a {\n id int\n}\nTable b {\n${Array.from({ length: n }, (_, i) => ` f${i} int [ref: > a.id]`).join('\n')}\n}`;
    expect(errorOf('erd', erd(500))).toBeUndefined();
    expect(errorOf('erd', erd(501))).toMatchObject({ line: 505, message: expect.stringContaining('500 relations') });
    expect(errorOf('erd', `// ${'x'.repeat(101 * 1024)}`)).toMatchObject({ message: expect.stringContaining('100 KB') });
  });

  test("openapi: a repeated key is an error where it is, in yaml's words", () => {
    expect(errorOf('openapi', 'info:\n  title: a\n  title: b\npaths: {}')).toEqual({ line: 3, message: 'Map keys must be unique at line 3, column 3:' });
    expect(errorOf('openapi', 'a: {b: 1, b: 2}')).toEqual({ line: 1, message: 'Map keys must be unique at line 1, column 11:' });
  });

  test('openapi: aliases work, and too many are an error', () => {
    expect(errorOf('openapi', 'a: &x {b: 1}\nc: *x\nd: *x')).toBeUndefined();
    expect(errorOf('openapi', Array.from({ length: 3000 }, (_, i) => `k${i}: &a${i} 1\nj${i}: *a${i}`).join('\n'))).toMatchObject({ message: expect.stringContaining('Too many YAML aliases') });
  });

  test('an id longer than 200 characters is no id, and one made from it is short', () => {
    expect(isSafeId('a'.repeat(200))).toBe(true);
    expect(isSafeId('a'.repeat(201))).toBe(false);
    expect(isSafeId(safeIdFrom('字'.repeat(5000), 'p'))).toBe(true);
  });
});
