// HTML to Markdown with turndown's rules and a walk of our own. Turndown's walk reads the text under an
// element again for every element around it, and copies the whole result for every node it adds: on a
// page of many or deeply nested elements that takes time in the square of its size. Here the page is
// parsed by the parser turndown uses, what the rules ask of a node is worked out once from the bottom
// up, and the result is put together in one pass. The output is turndown's (tests/html-equiv.test.ts).

import { createRequire } from 'node:module';
import type TurndownService from 'turndown';
import { dropEnd } from './text.ts';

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
  /** The parser may have put text in it that is not its own (see MAX_OPEN). */
  over?: boolean;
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

// ---------------------------------------------------------------- parsing

// The parser keeps every open element in a list it looks through for a tag, and opens each bold never
// closed again in every paragraph after it. Both lists are held to a length here, as the parser keeps them,
// so nothing is guessed from the HTML's text and no tag is taken out of it: all the text is in the tree.

/** The most elements open inside each other: past it, what opens goes beside the one before it. A page has a few dozen. */
const MAX_OPEN = 200;
/** The most styles (bold, a link, a font) kept to open again, since the last table cell. */
const MAX_STYLES = 50;
/** How often styles are opened again in one page, before they are not any more. */
const MAX_REOPENED = 50_000;
const STYLES = new Set('a b big code em font i nobr s small strike strong tt u'.split(' '));
/** Open elements the parser reads its state from: never taken off its list early. */
const STAYS = new Set('html head body frameset table caption colgroup tbody thead tfoot tr td th template select'.split(' '));
const HTML = 'http://www.w3.org/1999/xhtml';

interface Open {
  localName: string;
  namespaceURI: string;
  parentNode: Open | null;
  nextSibling: Open | null;
  /** insertBefore on `parent`, as the parser adds each element: without a climb to the root to see it is allowed. */
  _insertOrReplace(parent: Open, before: Open | null, replace: boolean): void;
  appendChild(e: Open): void;
  firstChild: Open | null;
  /** A `template`: what is in it, kept out of the tree. */
  content?: Open;
  /** Open when the page passed MAX_OPEN, or opened later: text that is not its own may be in it. */
  over?: boolean;
}
interface Stack {
  elements: Open[];
  top: Open;
  push(e: Open): void;
  pop(): void;
  truncate(length: number): void;
}
interface Styles {
  list: Open[];
  attrs: unknown[];
  MARKER: Open;
  push(e: Open, attrs: unknown[]): void;
}
interface Parser {
  new (): { parse(html: string, end: boolean): void; document(): { getElementById(id: string): HtmlNode | null } };
  ElementStack: new () => Stack;
  ActiveFormattingElements: new () => Styles;
}
// The parser turndown itself depends on, found from where turndown is.
export const HTMLParser = createRequire(createRequire(import.meta.url).resolve('turndown'))('@mixmark-io/domino/lib/HTMLParser') as Parser;

/** The parse that is running (one at a time: nothing in it waits). */
let now = fresh();
function fresh() {
  return { stack: null as Stack | null, styles: null as Styles | null, reopened: 0, over: false, templates: [] as Open[] };
}

const keep = (e: Open) => {
  e.over = true;
  if (e.content) now.templates.push(e);
};

class BoundedStack extends HTMLParser.ElementStack {
  constructor() {
    super();
    now.stack = this;
  }
  /** One by one: setting a long array's length copies it, at each closing tag of a deep page. */
  override truncate(length: number): void {
    while (this.elements.length > length) this.pop();
  }
  override push(e: Open): void {
    const n = this.elements.length;
    if (n >= MAX_OPEN) {
      const last = this.top;
      if (last.namespaceURI !== HTML || !STAYS.has(last.localName)) {
        this.pop();
        // Beside it, not in what is now open: that may be a table, which holds no text of its own.
        if (e.parentNode === last) e._insertOrReplace(last.parentNode!, last.nextSibling, false);
      }
    }
    super.push(e);
    // From here on a closing tag may be for an element taken off the list, and what it should have closed
    // stays open: nothing open now or opened later takes the text in it away.
    if (now.over) keep(e);
    else if (n >= MAX_OPEN - 1) {
      now.over = true;
      this.elements.forEach(keep);
    }
    if (STYLES.has(e.localName) && e.namespaceURI === HTML) now.reopened++;
    else if (now.reopened > MAX_REOPENED) now.styles!.list.length = now.styles!.attrs.length = 0;
  }
}

class BoundedStyles extends HTMLParser.ActiveFormattingElements {
  constructor() {
    super();
    now.styles = this;
  }
  override push(e: Open, attrs: unknown[]): void {
    // Opened by a tag of the page, not again.
    now.reopened--;
    const first = this.list.length - MAX_STYLES;
    if (first >= 0 && this.list.lastIndexOf(this.MARKER) < first) {
      this.list.splice(first, 1);
      this.attrs.splice(first, 1);
    }
    super.push(e, attrs);
  }
}

/** A parser with the two lists above: it makes its own as it is made, from what the module holds then. */
export function boundedParser(from: Parser = HTMLParser): InstanceType<Parser> {
  const { ElementStack, ActiveFormattingElements } = from;
  now = fresh();
  from.ElementStack = BoundedStack;
  from.ActiveFormattingElements = BoundedStyles;
  try {
    const parser = new from();
    // A version that makes its own would parse without a limit, and nothing would show it.
    const missed = [!now.stack && 'list of open elements', !now.styles && 'list of styles'].filter(Boolean);
    if (missed.length) throw new Error(`The HTML parser (@mixmark-io/domino) did not take the bounded ${missed.join(' and ')}: src/html-dom.ts does not fit its version`);
    return parser;
  } finally {
    from.ElementStack = ElementStack;
    from.ActiveFormattingElements = ActiveFormattingElements;
  }
}

function parse(html: string): HtmlNode {
  const parser = boundedParser();
  parser.parse(`<x-turndown id="turndown-root">${html}</x-turndown>`, true);
  // What is in a template open past MAX_OPEN goes in the tree; the inner ones first.
  for (const t of now.templates.reverse()) while (t.content!.firstChild) t.appendChild(t.content!.firstChild);
  // The page is not held on to.
  now = fresh();
  return parser.document().getElementById('turndown-root')!;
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
  const { rules, options } = td as unknown as { rules: { forNode(n: HtmlNode): Rule; _remove: Rule[] }; options: object };
  const root = parse(html);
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
    const kept = n.over && rules._remove.includes(rule);
    return lead + (kept ? content : rule.replacement(content, n, options)) + trail;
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
