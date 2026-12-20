// HTML to Markdown with turndown's rules and a walk of our own. Turndown's walk reads the text under an
// element again for every element around it, and copies the whole result for every node it adds: on a
// page of many or deeply nested elements that takes time in the square of its size. Here the page is
// parsed by the parser turndown uses, what the rules ask of a node is worked out once from the bottom
// up, and the result is put together in one pass. The output is turndown's (tests/html-equiv.test.ts).

import { createRequire } from 'node:module';
import type TurndownService from 'turndown';
import { dropEnd } from './text.ts';

// The parser turndown itself depends on, found from where turndown is.
const ours = createRequire(import.meta.url);
const domino = createRequire(ours.resolve('turndown'))('@mixmark-io/domino') as { createDocument(html: string): { getElementById(id: string): HtmlNode | null } };

/** A node of the parsed page, with what turndown's rules read from it. */
export interface HtmlNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  data: string;
  firstChild: HtmlNode | null;
  nextSibling: HtmlNode | null;
  previousSibling: HtmlNode | null;
  parentNode: HtmlNode | null;
  removeChild(n: HtmlNode): void;
  getAttribute?(name: string): string | null;
  isBlock?: boolean;
  isCode?: boolean;
  isBlank?: boolean;
  /** An `li`: its place among its parent's elements. */
  place?: number;
  /** How many lists' items, quotes and tables are around it. */
  depth?: number;
  edges?: Edges;
}

/** The children, by the links between them: asking for `childNodes` makes each later step a search. */
export function* kids(n: HtmlNode): Generator<HtmlNode> {
  for (let k = n.firstChild; k; k = k.nextSibling) yield k;
}

const ELEMENT = 1;
/** As /\s/ tests one character, quickly for the common ones. */
const isSpace = (c: string) => c === ' ' || c === '\n' || (c < '!' ? c >= '\t' && c <= '\r' : c > '~' && /\s/.test(c));
const isText = (n: HtmlNode) => n.nodeType === 3 || n.nodeType === 4;

// Turndown's own lists.
const BLOCK = new Set('ADDRESS ARTICLE ASIDE AUDIO BLOCKQUOTE BODY CANVAS CENTER DD DIR DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM FRAMESET H1 H2 H3 H4 H5 H6 HEADER HGROUP HR HTML ISINDEX LI MAIN MENU NAV NOFRAMES NOSCRIPT OL OUTPUT P PRE SECTION TABLE TBODY TD TFOOT TH THEAD TR UL'.split(' '));
const VOID = new Set('AREA BASE BR COL COMMAND EMBED HR IMG INPUT KEYGEN LINK META PARAM SOURCE TRACK WBR'.split(' '));
const MEANINGFUL = new Set('A TABLE THEAD TBODY TFOOT TH TD IFRAME SCRIPT AUDIO VIDEO'.split(' '));

// ---------------------------------------------------------------- before parsing

/** The most elements open at once, and of those that only style text: a page has a few dozen, and a few. */
const MAX_OPEN = 100;
const MAX_STYLES = 20;
/** The parser opens a bold never closed again in each paragraph after it: past this many such openings, styles end. */
const MAX_REOPENED = 50_000;
const STYLES = new Set('b big code em font i nobr s small strike strong tt u'.split(' '));
/** Elements that do not go deeper by themselves: no content, or closed by the next of their kind. */
const FLAT = new Set('a area base br col command dd dt embed hr img input keygen li link meta option p param source tbody td tfoot th thead tr track wbr'.split(' '));
/** Elements whose content is not tags. */
const RAW = new Set('script style textarea title xmp iframe noembed noframes'.split(' '));

/**
 * `html` without the tags that open more than MAX_OPEN elements inside each other (MAX_STYLES for bold and
 * the like), and their closing tags; the text in them stays. The parser looks through every open element
 * for each tag, and the walk goes one call deeper for each. A page within the limits is left as it is.
 */
export function capNesting(html: string): string {
  let out = '';
  let last = 0;
  let open = 0;
  let styles: string[] = [];
  let reopened = 0;
  // Left out and not closed yet, by kind.
  let leftOut = 0;
  let stylesOut = 0;
  let lower: string | null = null;
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i)) {
    if (html.startsWith('<!--', i)) {
      const e = html.indexOf('-->', i + 4);
      if (e < 0) break;
      i = e + 3;
      continue;
    }
    let k = i + 1;
    const closing = html[k] === '/';
    if (closing) k++;
    const from = k;
    if (!/[a-z]/i.test(html[from] ?? '')) {
      i++;
      continue;
    }
    while (k < html.length && /[^\s/>]/.test(html[k]!)) k++;
    const name = html.slice(from, Math.min(k, from + 40)).toLowerCase();
    // To the tag's end; a `>` in a quoted value is part of it.
    while (k < html.length && html[k] !== '>') {
      const q = html[k] === '=' ? /[^\s]/.exec(html.slice(k + 1, k + 40)) : null;
      if (q && (q[0] === '"' || q[0] === "'")) {
        const e = html.indexOf(q[0], k + 2 + q.index);
        if (e < 0) break;
        k = e + 1;
      } else k++;
    }
    if (html[k] !== '>') break;
    const end = k + 1;
    let drop = false;
    if (RAW.has(name) && !closing) {
      lower ??= html.toLowerCase();
      const e = lower.indexOf(`</${name}`, end);
      if (e < 0) break;
      i = e;
      continue;
    }
    if (STYLES.has(name)) {
      if (reopened > MAX_REOPENED) drop = true;
      else if (!closing) (drop = styles.length >= MAX_STYLES) ? stylesOut++ : styles.push(name);
      else if (stylesOut) (drop = true), stylesOut--;
      else styles.pop();
    } else if (!closing && styles.length && (reopened += styles.length) > MAX_REOPENED) {
      out += html.slice(last, i) + styles.reverse().map(s => `</${s}>`).join('');
      last = i;
      styles = [];
    }
    if (!STYLES.has(name) && !FLAT.has(name)) {
      if (!closing) (drop = open >= MAX_OPEN) ? leftOut++ : open++;
      else if (leftOut) (drop = true), leftOut--;
      else if (open) open--;
    }
    if (drop) {
      out += html.slice(last, i);
      last = end;
    }
    i = end;
  }
  return last === 0 ? html : out + html.slice(last);
}

// ---------------------------------------------------------------- after parsing

/** The longest run of blanks kept, and how much of each end of a longer one stays. */
const MAX_BLANKS = 1000;
const KEEP = MAX_BLANKS / 2;

/**
 * Cuts every run of blanks longer than MAX_BLANKS to its first and last KEEP. A run goes on through
 * comments and through tags that end no line, so no spelling of a blank and nothing invisible in between
 * hides one. Its end stays, as in a `pre` that is the last line break and the indentation after it.
 */
function cutBlanks(root: HtmlNode): void {
  let run: { n: HtmlNode; from: number; to: number }[] = [];
  let size = 0;
  const close = () => {
    if (size > MAX_BLANKS) {
      let at = 0;
      for (const { n, from, to } of run) {
        // What of this piece is in the middle of the run.
        const a = Math.max(from, from + KEEP - at);
        const b = Math.min(to, from + (size - KEEP) - at);
        at += to - from;
        if (a < b) cuts.push({ n, a, b });
      }
    }
    run = [];
    size = 0;
  };
  const cuts: { n: HtmlNode; a: number; b: number }[] = [];
  for (let n: HtmlNode | null = root.firstChild; n; ) {
    if (isText(n)) {
      const t = n.data;
      for (let i = 0; i < t.length; ) {
        let j = i;
        while (j < t.length && isSpace(t[j]!)) j++;
        if (j > i) {
          run.push({ n, from: i, to: j });
          size += j - i;
        }
        if (j < t.length) close();
        while (j < t.length && !isSpace(t[j]!)) j++;
        i = j;
      }
    } else if (n.nodeType === ELEMENT && (BLOCK.has(n.nodeName) || VOID.has(n.nodeName))) close();
    if (n.firstChild) {
      n = n.firstChild;
      continue;
    }
    while (n && n !== root && !n.nextSibling) {
      n = n.parentNode;
      if (n && BLOCK.has(n.nodeName)) close();
    }
    n = n === root || !n ? null : n.nextSibling;
  }
  close();
  // Back to front, each node's text put together once.
  for (let i = cuts.length; i > 0; ) {
    const n = cuts[i - 1]!.n;
    const t = n.data;
    const parts: string[] = [];
    let end = t.length;
    while (i > 0 && cuts[i - 1]!.n === n) {
      const c = cuts[--i]!;
      parts.push(t.slice(c.b, end));
      end = c.a;
    }
    parts.push(t.slice(0, end));
    n.data = parts.reverse().join('');
  }
}

/** Whitespace as a browser shows it: turndown's collapseWhitespace (from collapse-whitespace, MIT, Luc Thevenard). */
function collapse(root: HtmlNode): void {
  const isPre = (n: HtmlNode) => n.nodeName === 'PRE';
  const next = (prev: HtmlNode | null, n: HtmlNode): HtmlNode => ((prev && prev.parentNode === n) || isPre(n) ? (n.nextSibling ?? n.parentNode!) : (n.firstChild ?? n.nextSibling ?? n.parentNode!));
  const remove = (n: HtmlNode) => {
    const after = n.nextSibling ?? n.parentNode!;
    n.parentNode!.removeChild(n);
    return after;
  };
  if (!root.firstChild) return;
  let prevText: HtmlNode | null = null;
  let keepLeading = false;
  let prev: HtmlNode | null = null;
  const trimLast = (n: HtmlNode) => {
    if (n.data.endsWith(' ')) n.data = n.data.slice(0, -1);
  };
  for (let n = next(prev, root); n !== root; ) {
    if (isText(n)) {
      let t = n.data.replace(/[ \r\n\t]+/g, ' ');
      if ((!prevText || prevText.data.endsWith(' ')) && !keepLeading && t[0] === ' ') t = t.slice(1);
      if (!t) {
        n = remove(n);
        continue;
      }
      if (t !== n.data) n.data = t;
      prevText = n;
    } else if (n.nodeType === ELEMENT) {
      if (BLOCK.has(n.nodeName) || n.nodeName === 'BR') {
        if (prevText) trimLast(prevText);
        prevText = null;
        keepLeading = false;
      } else if (VOID.has(n.nodeName) || isPre(n)) {
        prevText = null;
        keepLeading = true;
      } else if (prevText) keepLeading = false;
    } else {
      n = remove(n);
      continue;
    }
    const after = next(prev, n);
    prev = n;
    n = after;
  }
  if (prevText) {
    trimLast(prevText);
    if (!prevText.data) remove(prevText);
  }
}

/** What an element's text is like, without putting the text together. */
interface Edges {
  /** The whitespace its text starts and ends with; both are the whole text when it is `blank`. */
  lead: string;
  trail: string;
  blank: boolean;
  /** It has an element in it that counts though it has no text. */
  solid: boolean;
}

const PLAIN: Edges = { lead: '', trail: '', blank: false, solid: false };

function edgesOfText(t: string): Edges {
  let a = 0;
  while (a < t.length && isSpace(t[a]!)) a++;
  if (t && a === 0 && !isSpace(t[t.length - 1]!)) return PLAIN;
  if (a === t.length) return { lead: t, trail: t, blank: true, solid: false };
  let b = t.length;
  while (isSpace(t[b - 1]!)) b--;
  return { lead: t.slice(0, a), trail: t.slice(b), blank: false, solid: false };
}

// ---------------------------------------------------------------- the walk

const isAscii = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n';

interface Rule {
  replacement(content: string, node: HtmlNode, options: object): string;
}

/** Pieces joined as turndown joins them: at most one blank line between two, and the newlines they have. */
class Joined {
  private parts: string[] = [];
  /** Newlines at the end, not in `parts`. */
  private ends = 0;
  add(s: string): void {
    if (!s) return;
    let a = 0;
    while (a < s.length && s[a] === '\n') a++;
    const gap = Math.min(2, Math.max(this.ends, a));
    if (a === s.length) {
      this.ends = gap;
      return;
    }
    let b = s.length;
    while (s[b - 1] === '\n') b--;
    if (gap) this.parts.push(gap === 2 ? '\n\n' : '\n');
    this.parts.push(b - a === s.length ? s : s.slice(a, b));
    this.ends = s.length - b;
  }
  toString(): string {
    return this.parts.join('') + '\n'.repeat(this.ends);
  }
}

/** The page `html` as Markdown by the rules of `td`. */
export function convert(td: TurndownService, html: string): string {
  const { rules, options } = td as unknown as { rules: { forNode(n: HtmlNode): Rule }; options: object };
  const root = domino.createDocument(`<x-turndown id="turndown-root">${capNesting(html)}</x-turndown>`).getElementById('turndown-root')!;
  cutBlanks(root);
  collapse(root);

  const measure = (n: HtmlNode, isCode: boolean, depth: number): Edges => {
    const name = n.nodeName;
    n.isBlock = BLOCK.has(name);
    // A cell is converted as a text of its own.
    n.isCode = name === 'CODE' || (isCode && name !== 'TD' && name !== 'TH');
    n.depth = depth;
    const inside = name === 'LI' || name === 'BLOCKQUOTE' || name === 'TABLE' ? depth + 1 : depth;
    const e: Edges = { lead: '', trail: '', blank: true, solid: false };
    let place = 0;
    for (let k = n.firstChild; k; k = k.nextSibling) {
      const of = isText(k) ? edgesOfText(k.data) : measure(k, n.isCode, inside);
      if (!isText(k)) k.place = place++;
      k.edges = of;
      if (e.blank) e.lead += of.lead;
      if (of.blank) e.trail += of.trail;
      else {
        e.blank = false;
        e.trail = of.trail;
      }
      e.solid ||= of.solid || VOID.has(k.nodeName) || MEANINGFUL.has(k.nodeName);
    }
    n.isBlank = e.blank && !e.solid && !VOID.has(name) && !MEANINGFUL.has(name);
    return e;
  };
  measure(root, false, 0);

  /** Whether the text beside `n` touches it with a space, so `n` needs none of its own there. */
  const touched = (k: HtmlNode | null, end: 'lead' | 'trail') => {
    if (!k || (k.nodeType === ELEMENT && k.isBlock)) return false;
    const e = k.edges!;
    return end === 'trail' ? e.trail.endsWith(' ') : e.lead.startsWith(' ');
  };
  const element = (n: HtmlNode): string => {
    const rule = rules.forNode(n);
    // A `pre` is written from its text, not from what its elements would be.
    let content = n.nodeName === 'PRE' ? '' : inside(n);
    let lead = '';
    let trail = '';
    if (!n.isBlock) {
      const e = n.edges!;
      lead = e.lead;
      let a = 0;
      while (a < lead.length && isAscii(lead[a]!)) a++;
      if (a && touched(n.previousSibling, 'trail')) lead = lead.slice(a);
      if (!e.blank) {
        trail = e.trail;
        const kept = dropEnd(trail, isAscii);
        if (kept.length < trail.length && touched(n.nextSibling, 'lead')) trail = kept;
      }
      if (lead || trail) content = content.trim();
    }
    return lead + rule.replacement(content, n, options) + trail;
  };
  const inside = (n: HtmlNode): string => {
    const out = new Joined();
    for (let k = n.firstChild; k; k = k.nextSibling) out.add(isText(k) ? (n.isCode ? k.data : td.escape(k.data)) : element(k));
    return out.toString();
  };
  return inside(root)
    .replace(/^[\t\r\n]+/, '')
    .trimEnd();
}
