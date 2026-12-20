// convert() (src/html-dom.ts) walks a page itself with turndown's rules. With turndown's own rules it
// gives what turndown gives, on seeded random HTML of the tags, blanks and marks that matter to it.
import { expect, test } from 'bun:test';
import TurndownService from 'turndown';
import { capNesting, convert } from '../src/html-dom.ts';

const tags = ['p', 'div', 'span', 'b', 'i', 'em', 'strong', 'code', 'ul', 'ol', 'li', 'blockquote', 'h2', 'a href="https://x.test/a"', 'a href=""', 'table', 'tr', 'td', 'br', 'img src="a.png" alt="x"', 'hr', 'svg', 'u', 'ol start="3"', 'input', 'sup', 'dl', 'dt'];
const words = ['a', 'b c', ' ', '  ', '\n', '\u00a0', '&nbsp;', ' x', 'y ', '*', '`', '``', '1. ', '- ', '<!-- c -->', '&lt;', '字', '\t', '\\', '#', '\r\n', '_', '\u2003', '[', ']', '+ ', '<pre><code>  a\n\n b </code></pre>'];

test('convert() gives what turndown gives (20,000 random pages)', () => {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  // convert() gives a `pre` no content: its rules write it from its text, as the importer's do.
  td.addRule('barePre', { filter: n => n.nodeName === 'PRE' && n.firstChild?.nodeName !== 'CODE', replacement: (_c, n) => `\n\n[[${n.textContent}]]\n\n` });
  let seed = 3;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor(seed / 65536) % n);
  const wrong: unknown[] = [];
  for (let k = 0; k < 20_000 && wrong.length < 3; k++) {
    let html = '';
    const open: string[] = [];
    for (let i = 2 + rand(22); i > 0; i--) {
      const r = rand(10);
      if (r < 4) html += words[rand(words.length)];
      else if (r < 8) {
        const t = tags[rand(tags.length)]!;
        html += `<${t}>`;
        open.push(t.split(' ')[0]!);
      } else if (open.length) html += `</${rand(4) ? open.pop()! : open.splice(rand(open.length), 1)[0]!}>`;
    }
    const old = td.turndown(html);
    const now = convert(td, html);
    if (old !== now) wrong.push({ html, old, now });
  }
  expect(wrong).toEqual([]);
});

test('a page nested as pages are is parsed as it is; deeper, only the tags go', () => {
  const page = `${'<div>'.repeat(60)}<p>a<b>b</b></p>${'</div>'.repeat(60)}${'<p>x'.repeat(5000)}${'<b>y</b>'.repeat(5000)}<!-- ${'<div>'.repeat(500)} --><script>${'"<div>"'.repeat(500)}</script>`;
  expect(capNesting(page)).toBe(page);
  const deep = capNesting(`${'<div title="a>b">'.repeat(300)}text${'</div>'.repeat(300)}<p>after</p>`);
  expect(deep).toContain('text');
  expect(deep.match(/<div/g)!.length).toBe(deep.match(/<\/div/g)!.length);
  expect(deep).toEndWith('<p>after</p>');
});
