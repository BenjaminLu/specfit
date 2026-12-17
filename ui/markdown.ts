// The document's Markdown as it reads: what Prose shows for a heading, a paragraph and the
// code between them. It covers what specs use: bold, italics, code, links, lists, tables, quotes and
// line breaks. Everything is escaped; anything else stays as it was written. A picture is
// shown as a link: the page loads nothing from outside.

import { FENCE_RE } from '../src/parse/doc.ts';
import { esc } from './util.ts';

const PUNCT = '[!-/:-@\\[-`{-~]';
const URL_PART = '\\(\\s*<?((?:[^\\s()<>]|\\([^\\s()]*\\))*)>?(?:\\s+"[^"]*")?\\s*\\)';
const LABEL = '((?:\\\\.|`[^`]*`|[^\\]\\\\`])*)';
const INLINE = new RegExp(
  [
    `\\\\(${PUNCT})`, // 1: an escaped character
    '(`+)(?!`)(.+?)(?<!`)\\2(?!`)', // 2, 3: code
    `!\\[${LABEL}\\]${URL_PART}`, // 4, 5: a picture
    `\\[${LABEL}\\]${URL_PART}`, // 6, 7: a link
    '\\*\\*(?=\\S)(.+?)(?<=\\S)\\*\\*(?!\\*)', // 8: bold
    '(?<![\\w*])\\*(?=[^\\s*])(.+?)(?<=[^\\s*])\\*(?![\\w*])', // 9: italics
    '(<br\\s*/?>| {2,}\\n)', // 10: a line break
  ].join('|'),
  'gs',
);

const link = (href: string, html: string) =>
  /^(https?:\/\/|mailto:)/i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html;

/** One run of text. */
export function inlineHTML(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    out += esc(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) out += esc(m[1]);
    else if (m[3] !== undefined) out += `<code>${esc(m[3].replace(/^ (.*\S.*) $/s, '$1'))}</code>`;
    else if (m[5] !== undefined) out += link(m[5], `${inlineHTML(m[4]!) || esc(m[5])}`);
    else if (m[7] !== undefined) out += link(m[7], inlineHTML(m[6]!));
    else if (m[8] !== undefined) out += `<b>${inlineHTML(m[8])}</b>`;
    else if (m[9] !== undefined) out += `<em>${inlineHTML(m[9])}</em>`;
    else out += '<br>';
  }
  return out + esc(text.slice(last));
}

/** The same text with no marks, for a label. */
export const plainText = (text: string): string =>
  text
    .replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(INLINE, (_m, ch, _t, code, alt, _s, label, _h, bold, em) => ch ?? code ?? (alt !== undefined ? plainText(alt) : label !== undefined ? plainText(label) : bold !== undefined ? plainText(bold) : em !== undefined ? plainText(em) : ' '));

const ITEM = /^(\s*)(?:([-*+])|(\d{1,9}[.)]))\s+(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** A table row's cells; `\|` is a bar in the text. */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map(c => c.trim().replace(/\\\|/g, '|'));

/** A paragraph of the document, which may be a list, a table or a quote. */
export function blockHTML(text: string): string {
  const lines = text.split('\n');
  let out = '';
  let para: string[] = [];
  let items: { depth: number; n: string | undefined; text: string }[] = [];
  let indents: number[] = [];
  const flush = () => {
    if (para.length) out += `<div>${inlineHTML(para.join('\n').trim())}</div>`;
    if (items.length) out += `<ul>${items.map(i => `<li class="d${Math.min(i.depth, 4)}"><span class="mk">${i.n ? esc(i.n) : '•'}</span><span>${inlineHTML(i.text)}</span></li>`).join('')}</ul>`;
    para = [];
    items = [];
    indents = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.includes('|') && lines[i + 1]?.includes('|') && DIVIDER.test(lines[i + 1]!)) {
      flush();
      const head = cells(line);
      const row = (tag: string, cs: string[]) => `<tr>${head.map((_, c) => `<${tag}>${inlineHTML(cs[c] ?? '')}</${tag}>`).join('')}</tr>`;
      out += `<div class="tbl"><table><thead>${row('th', head)}</thead><tbody>`;
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) out += row('td', cells(lines[i]!));
      out += '</tbody></table></div>';
      i--;
      continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
      out += '<hr>';
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const from = i;
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]!)) i++;
      out += `<blockquote>${blockHTML(lines.slice(from, i + 1).map(l => l.replace(/^\s*> ?/, '')).join('\n'))}</blockquote>`;
      continue;
    }
    const li = ITEM.exec(line);
    if (li) {
      if (para.length) flush();
      const at = li[1]!.length;
      // A list whose first item is indented goes on from one above it, past a blank line.
      if (!indents.length && at >= 2) indents.push(0);
      while (indents.length && indents.at(-1)! > at) indents.pop();
      if (indents.at(-1) !== at) indents.push(at);
      items.push({ depth: indents.length - 1, n: li[3], text: li[4]! });
    } else if (items.length) items.at(-1)!.text += `\n${line.trim()}`;
    else para.push(line);
  }
  flush();
  return out;
}

/**
 * The code blocks in a run of text between two nodes, which the parser keeps as text. The fence lines of a
 * Specfit block are such text too, with the block itself a node: the opening one ends the run, the closing one begins it.
 */
export function codeHTML(text: string, afterBlock: boolean): string {
  const lines = text.split(/\r?\n/);
  let out = '';
  for (let i = afterBlock ? 1 : 0; i < lines.length; i++) {
    const open = FENCE_RE.exec(lines[i]!);
    if (!open) continue;
    const from = i + 1;
    const mark = open[1]!;
    const closes = (l: string) => /^(`+|~+)\s*$/.test(l) && l[0] === mark[0] && l.trimEnd().length >= mark.length;
    for (i = from; i < lines.length && !closes(lines[i]!); i++);
    const code = lines.slice(from, i).join('\n');
    const lang = /^\s*([\w+#-]+)/.exec(open[2]!)?.[1];
    if (lang === 'mermaid' && code.trim()) {
      // Drawn by ui/mermaid.ts, which then folds the source.
      out += `<figure class="code mmd"><div class="mmd-svg"></div><details open><summary class="mono">mermaid</summary><pre tabindex="0">${esc(code)}</pre></details></figure>`;
      continue;
    }
    if (code.trim()) out += `<figure class="code">${lang ? `<figcaption class="mono">${esc(lang)}</figcaption>` : ''}<pre tabindex="0">${esc(code)}</pre></figure>`;
  }
  return out;
}
