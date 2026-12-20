// convert() (src/html-dom.ts) walks a page itself with turndown's rules. With turndown's own rules it
// gives what turndown gives, on seeded random HTML of the tags, blanks and marks that matter to it.
import { describe, expect, test } from 'bun:test';
import TurndownService from 'turndown';
import { boundedParser, convert, HTMLParser } from '../src/html-dom.ts';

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

// Long pages that are not deep, where a count of tags that forgets one way a tag closes drifts.
const tail = '<h2>Limits</h2><div>Max 5 seats per user</div><ul><li>one</li><li>two</li></ul><blockquote>q</blockquote><section>Refund in 24h</section><p>z <code>c</code> <b>k</b></p>';
const flat: Record<string, string> = {
  'a chart of 120 paths closed by />': `<svg>${'<path d="M0 0"/>'.repeat(120)}</svg>`,
  '50 icons of two shapes': '<p>item <svg viewBox="0 0 1 1"><path d="M0 0"/><circle r="1"/></svg></p>'.repeat(50),
  '120 spans closed by their div': '<div><span>x</div>'.repeat(120),
  'o:p closed by />': '<p>x<o:p/></p>'.repeat(120),
  'ac:emoticon closed by />': '<p><ac:emoticon ac:name="tick"/> x</p>'.repeat(120),
  'ruby with rt not closed': '<p><ruby>字<rt>zi</ruby></p>'.repeat(120),
  '120 mspace in math': '<math><mspace/><mi>x</mi></math>'.repeat(120),
  'bold not closed in 25 cells': `<table>${'<tr><td><b>x</td></tr>'.repeat(25)}</table>`,
  '40 fonts not closed': `<table><tr><td>${'<font>x<br>'.repeat(40)}</td></tr></table>`,
  '25 fonts not closed, then paragraphs': `<p>${'<font color="red">x<br>'.repeat(25)}</p>`,
};
const stock = () => {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  // As above.
  td.addRule('barePre', { filter: n => n.nodeName === 'PRE' && n.firstChild?.nodeName !== 'CODE', replacement: (_c, n) => `\n\n[[${n.textContent}]]\n\n` });
  td.remove(['svg', 'math', 'script', 'style'] as unknown as TurndownService.Filter);
  return td;
};

describe('a flat page, however long, is what turndown makes of it', () => {
  for (const [name, html] of Object.entries(flat)) {
    test(name, () => {
      const td = stock();
      const now = convert(td, html + tail);
      expect(now).toBe(td.turndown(html + tail));
      for (const t of ['Limits', 'Max 5 seats per user', 'two', 'Refund in 24h']) expect(now).toContain(t);
    });
  }

  test('300 random pages of 300 to 600 elements', () => {
    const td = stock();
    let seed = 9;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor(seed / 65536) % n);
    const bits = [
      () => '<p>w <o:p/></p>', () => '<p>w<p>w', () => '<ul><li>w<li>w</ul>', () => '<div><span>w</div>', () => '<svg><g><path/><path/></g></svg>',
      () => '<dl><dt>w<dd>w</dl>', () => '<ac:emoticon ac:name="a"/>w', () => '<ruby>w<rt>w</ruby>', () => '<math><mi>x</mi><mspace/></math>',
      () => `<table>${'<tr><td>w<td><b>w'.repeat(1 + rand(4))}</table>`, () => '<div><i>w</i><br/>w</div>', () => '<h3>w</h3>', () => '</div>w', () => '</span></b>w', () => '<section><font>w</font></section>', () => '<a name="x"/>w</a>', () => '<blockquote>w</blockquote>', () => '<img src="a.png"/>',
    ];
    const wrong: unknown[] = [];
    for (let k = 0; k < 300 && wrong.length < 2; k++) {
      let html = '';
      let n = 0;
      for (const size = 300 + rand(300); (html.match(/<[a-z]/g)?.length ?? 0) < size; ) html += bits[rand(bits.length)]!().replace(/\bw\b/g, () => `w${n++}`);
      const old = td.turndown(html + tail);
      const now = convert(td, html + tail);
      if (old !== now) wrong.push({ html: html.slice(0, 300), old: old.slice(-200), now: now.slice(-200) });
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe('a page deeper than any real one keeps all its text', () => {
  const opens = ['<div>', '<span>', '<p>', '<b>', '<b id=1>', '<i>', '<ul><li>', '<blockquote>', '<table><tr><td>', '<section>', '<font size=2>', '<button>', '<a href="/x">', '<pre>', '<object>', '<select>', '<svg>', '<h2>'];
  test.each([700, 3000])('%i of one tag, text at each level, closed', depth => {
    for (const open of opens.filter(o => !/button|object|select|svg/.test(o))) {
      const names = [...open.matchAll(/<(\w+)/g)].map(m => m[1]!);
      const html = `${Array.from({ length: depth }, (_, i) => `${open}t${i}e `).join('')}${names.reverse().map(n => `</${n}>`).join('').repeat(depth)}<p>after</p>`;
      const md = convert(stock(), html);
      const found = new Set(md.match(/t\d+e/g));
      expect([open, found.size, md.includes('after')]).toEqual([open, depth, true]);
    }
  }, 60_000);

  test('random pages 600 to 1500 deep: no text turndown keeps is gone', () => {
    const td = stock();
    td.remove(['button', 'select', 'object'] as unknown as TurndownService.Filter);
    let seed = 5;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor(seed / 65536) % n);
    const lost: unknown[] = [];
    for (let k = 0; k < 20 && lost.length < 2; k++) {
      let html = '';
      let n = 0;
      const open: string[] = [];
      const few = Array.from({ length: 4 }, () => opens[rand(opens.length)]!);
      for (const size = 600 + rand(900), all = size * 3; n < all; ) {
        html += `t${n++}e `;
        if (n < size * 1.5 ? rand(5) : !rand(4)) {
          const t = few[rand(few.length)]!;
          html += t;
          open.push(...[...t.matchAll(/<(\w+)/g)].map(m => m[1]!));
        } else if (open.length) html += `</${rand(6) ? open.pop()! : open[rand(open.length)]!}>`;
      }
      const now = new Set(convert(td, html).match(/t\d+e/g));
      const gone = [...new Set(td.turndown(html).match(/t\d+e/g))].filter(t => !now.has(t));
      if (gone.length) lost.push({ few, gone: gone.length, first: gone.slice(0, 3) });
    }
    expect(lost).toEqual([]);
  }, 120_000);
});

test('a parser that does not take the bounded lists is an error, not a parser without limits', () => {
  // As a later version of the library may do: its own classes by name, whatever the module holds.
  const { ElementStack, ActiveFormattingElements } = HTMLParser;
  const made = (stack: boolean, styles: boolean) => {
    class Own {
      static ElementStack = ElementStack;
      static ActiveFormattingElements = ActiveFormattingElements;
      stack = new (stack ? Own.ElementStack : ElementStack)();
      styles = new (styles ? Own.ActiveFormattingElements : ActiveFormattingElements)();
      parse() {}
      document() {
        return { getElementById: () => null };
      }
    }
    return () => boundedParser(Own);
  };
  expect(made(true, true)).not.toThrow();
  expect(made(false, true)).toThrow(/list of open elements/);
  expect(made(true, false)).toThrow(/list of styles/);
  expect(made(false, false)).toThrow(/@mixmark-io\/domino/);
  // The module is left as it was.
  expect(HTMLParser.ElementStack).toBe(ElementStack);
});
