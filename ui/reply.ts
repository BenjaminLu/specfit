// A reply as HTML. Agents write a little Markdown, so this reads a little: **bold**, `code`,
// code blocks and - lists, and the targets that resolve become links to the element. All of the
// text is escaped; anything else stays as it was written.

import { fullLabel, REG } from './state.ts';
import { esc } from './util.ts';
import { MAX_TARGET, TARGET_START, targetFinder } from '../src/reply-targets.ts';

/**
 * `**bold**` within one line, read as the regex /(?<![\w*])\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*(?!\*)/g
 * would, in one pass: an unclosed ** costs nothing, however long the text.
 */
export function bold(s: string): string {
  const word = /[A-Za-z0-9_]/;
  const space = /\s/;
  // Where each ** could close: after a character that is neither space nor *, before no *.
  const closers: number[] = [];
  for (let p = 1; p + 1 < s.length; p++) if (s[p] === '*' && s[p + 1] === '*' && !space.test(s[p - 1]!) && s[p - 1] !== '*' && s[p + 2] !== '*') closers.push(p);
  // The end of the line each index is on.
  const eol: number[] = new Array(s.length + 1);
  for (let p = s.length, e = s.length; p >= 0; p--) {
    if (s[p] === '\n') e = p;
    eol[p] = e;
  }
  let out = '';
  let last = 0;
  let j = 0;
  for (let o = 0; o + 1 < s.length; o++) {
    if (s[o] !== '*' || s[o + 1] !== '*' || (o > 0 && (word.test(s[o - 1]!) || s[o - 1] === '*'))) continue;
    const first = s[o + 2];
    if (first === undefined || space.test(first) || first === '*') continue;
    while (j < closers.length && closers[j]! < o + 3) j++;
    const c = closers[j];
    if (c === undefined || c > eol[o]!) continue;
    out += `${s.slice(last, o)}<b>${s.slice(o + 2, c)}</b>`;
    last = c + 2;
    o = c + 1;
  }
  return out + s.slice(last);
}

/** Words with code, links and bold. */
function inline(text: string, known: Set<string>, find: ReturnType<typeof targetFinder>): string {
  // A code span, or where a target may start (see reply-targets.ts): the longest known target there is
  // the link, and a start with none is plain text.
  const re = new RegExp(`\`([^\`\n]+)\`|${TARGET_START.source}`, 'g');
  const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const link = (t: string, label: string) => `<button class="tlink" data-jump="${esc(t)}" title="${esc(fullLabel(t))}">${esc(label)}</button>`;
  // Finished pieces wait behind a mark, so bold is looked for around them and never inside.
  const done: string[] = [];
  const put = (html: string) => `${done.push(html) - 1}`;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index < last) continue; // inside an echo already dropped, or a target already linked
    const code = m[1];
    const t = code ?? find(text, m.index);
    if (t === null) continue; // a kind with no known target after it: plain text
    let before = text.slice(last, m.index);
    let end = code !== undefined ? m.index + m[0].length : m.index + t.length;
    if (known.has(t)) {
      const label = REG.get(t)?.label ?? t;
      const l = quote(label);
      // The link shows the element's label, so a label the agent wrote beside it would read twice:
      // "`flow:x#submit` (Submit)" and "`POST /bookings` (`openapi:api#postBookings`)", also in full-width brackets, both become one link.
      const after = new RegExp(`^\\s*[（(]\\s*\`?${l}\`?\\s*[)）]`).exec(text.slice(end, end + MAX_TARGET + 16));
      const lead = new RegExp(`(?:\\*\\*\`?${l}\`?\\*\\*|\`?${l}\`?)\\s*[（(]\\s*$`).exec(before.slice(-(MAX_TARGET + 16)));
      const close = lead ? /^\s*[)）]/.exec(text.slice(end, end + 64)) : null;
      if (after) end += after[0].length;
      else if (lead && close) {
        before = before.slice(0, before.length - Math.min(before.length, MAX_TARGET + 16) + lead.index);
        end += close[0].length;
      }
      out += esc(before) + put(link(t, label));
    } else {
      // `POST /bookings`(`openapi:api#postBookings`), also with the first in bold: a code span that is the label of the target right after it.
      const bold = before.endsWith('**') && text.startsWith('**', end);
      const from = bold ? end + 2 : end;
      const open = /^\s*[（(]\s*(`?)/.exec(text.slice(from, from + 64));
      const n = open ? find(text, from + open[0].length) : null;
      const close = n ? new RegExp(`^${open![1]}\\s*[)）]`).exec(text.slice(from + open![0].length + n.length, from + open![0].length + n.length + 64)) : null;
      if (n && close && (REG.get(n)?.label ?? n) === code) {
        out += esc(bold ? before.slice(0, -2) : before) + put(link(n, code));
        end = from + open![0].length + n.length + close[0].length;
      } else out += esc(before) + put(`<code>${esc(code!)}</code>`);
    }
    last = end;
  }
  out += esc(text.slice(last));
  return bold(out).replace(/(\d+)/g, (_, i: string) => done[Number(i)]!);
}

/** `links`: the targets that resolve. */
/** The last set of targets and its finder: a page shows many replies against the same set. */
let lastFinder: { links: string[]; known: Set<string>; find: ReturnType<typeof targetFinder> } | null = null;
function finderFor(links: string[]) {
  const same = lastFinder && lastFinder.links.length === links.length && lastFinder.links.every((l, i) => l === links[i]);
  if (!same) {
    const known = new Set(links);
    lastFinder = { links: [...links], known, find: targetFinder(known) };
  }
  return lastFinder!;
}

export function replyHTML(text: string, links: string[]): string {
  // One finder per set of targets: building it costs as much as the design has targets.
  const { known, find } = finderFor(links);
  const lines = text.replace(/[\r]/g, '').split('\n');
  // For each line, whether the next line with text on it is a list item (looked up once, back to front).
  const nextIsItem: boolean[] = [];
  for (let i = lines.length - 1, item = false; i >= 0; i--) {
    nextIsItem[i] = item;
    if (lines[i]!.trim()) item = /^\s*[-*]\s+\S/.test(lines[i]!);
  }
  let out = '';
  let para: string[] = [];
  let items: { sub: boolean; text: string }[] = [];
  const flush = () => {
    const p = para.join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
    if (p) out += `<p>${inline(p, known, find)}</p>`;
    if (items.length) out += `<ul>${items.map(i => `<li${i.sub ? ' class="sub"' : ''}>${inline(i.text, known, find)}</li>`).join('')}</ul>`;
    para = [];
    items = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```[^`]*$/.test(line)) {
      flush();
      const from = ++i;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) i++;
      out += `<pre>${esc(lines.slice(from, i).join('\n'))}</pre>`;
      continue;
    }
    const li = /^(\s*)[-*]\s+(\S.*)$/.exec(line);
    if (li) {
      if (para.length) flush();
      items.push({ sub: li[1]!.length > 1, text: li[2]! });
    } else if (items.length && /^\s+\S/.test(line)) items.at(-1)!.text += `\n${line.trim()}`;
    else if (items.length && !line.trim() && nextIsItem[i]) continue;
    else {
      if (items.length) flush();
      para.push(line);
    }
  }
  flush();
  return out;
}
