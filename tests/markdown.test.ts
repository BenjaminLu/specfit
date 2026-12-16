// What Prose shows for the document's Markdown (ui/markdown.ts).
import { describe, expect, test } from 'bun:test';
import { isBlock } from '../src/model.ts';
import { parseDoc } from '../src/parse/doc.ts';
import { blockHTML, codeHTML, inlineHTML, plainText } from '../ui/markdown.ts';

describe('a run of text', () => {
  test.each([
    ['\\[Draft\\] a\\_b', '[Draft] a_b'],
    ['**一段話。**接著 *斜* 和 `a_b **x**`', '<b>一段話。</b>接著 <em>斜</em> 和 <code>a_b **x**</code>'],
    ['[a `b`](https://x.test/p(1)?q=1&r=2)', '<a href="https://x.test/p(1)?q=1&amp;r=2" target="_blank" rel="noopener noreferrer">a <code>b</code></a>'],
    ['[圖 1](#arch)', '圖 1'],
    ['![Not imported: a.png](https://x.test/a.png)', '<a href="https://x.test/a.png" target="_blank" rel="noopener noreferrer">Not imported: a.png</a>'],
    ['2 * 3 * 4, snake_case_name, a ** b', '2 * 3 * 4, snake_case_name, a ** b'],
    ['a<br/>b', 'a<br>b'],
  ])('%s', (md, html) => expect(inlineHTML(md)).toBe(html));

  test('nothing in it runs', () => {
    expect(inlineHTML('[x](javascript:alert(1)) <img src=x onerror=y> **<i>**')).toBe('x &lt;img src=x onerror=y&gt; <b>&lt;i&gt;</b>');
    expect(inlineHTML('[x](https://a"onmouseover="y)')).not.toMatch(/"onmouseover="/);
  });

  test('a long run of open marks does not hang', () => {
    const t = performance.now();
    for (const s of ['**a ', '[a', '`', '*a ', '![', '\\[']) inlineHTML(s.repeat(3000));
    expect(performance.now() - t).toBeLessThan(2000);
  });

  test('a label has no marks', () => expect(plainText('- PRD [方案](https://x.test) `a` **b**')).toBe('PRD 方案 a b'));
});

describe('a paragraph', () => {
  test('nested and numbered lists, with text that goes on in the next line', () => {
    const html = blockHTML('- a\n  more\n    - b\n- c\n1. d');
    expect([...html.matchAll(/class="(d\d)"><span class="mk">([^<]+)<\/span><span>([^<]+)</g)].map(m => m.slice(1))).toEqual([['d0', '•', 'a\nmore'], ['d1', '•', 'b'], ['d0', '•', 'c'], ['d0', '1.', 'd']]);
    expect(blockHTML('  - b')).toContain('class="d1"');
  });
  test('a table, with a bar in a cell and a short row', () => {
    expect(blockHTML('| a | b |\n| --- | :-: |\n| `x` \\| y |')).toBe('<div class="tbl"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td><code>x</code> | y</td><td></td></tr></tbody></table></div>');
  });
  test('a quote', () => expect(blockHTML('> a\n> b')).toBe('<blockquote><div>a\nb</div></blockquote>'));
});

test('code between nodes is shown, once, and the fences of a Specfit block are not', () => {
  const doc = parseDoc('# T\n\n```json\n{"a": "<b>"}\n```\n\n<!-- @id p -->\ntext\n\n```flow id=f\nflowchart TD\n  a[A]\n```\n\n~~~\nplain\n~~~\n');
  let after = false;
  const html = doc.parts.map(p => {
    const s = p.type === 'text' ? codeHTML(p.text, after) : '';
    after = p.type === 'node' && isBlock(p.node);
    return s;
  });
  expect(html.join('').match(/<pre[^>]*>[^]*?<\/pre>/g)).toEqual(['<pre tabindex="0">{&quot;a&quot;: &quot;&lt;b&gt;&quot;}</pre>', '<pre tabindex="0">plain</pre>']);
});
