// design.md ⇄ DesignDoc. The document is cut into parts: recognised nodes (headings,
// paragraphs, the four block kinds), comment / question markers, and passthrough
// text for every other byte (blank lines, the title, fence lines, unknown fences,
// other HTML). Serializing joins the parts' exact source, so an unedited document
// round-trips byte for byte.

import type { Block, Comment, CommentStatus, DesignDoc, DocNode, Part, Prose, Question } from '../model.ts';
import { parseDbml } from './dbml.ts';
import { parseFlow } from './mermaid-flow.ts';
import { parseSeq } from './mermaid-seq.ts';
import { parseOpenapi } from './openapi.ts';

const BLOCK_KINDS = ['flow', 'sequence', 'erd', 'openapi'] as const;
type BlockKind = (typeof BLOCK_KINDS)[number];

export const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
/**
 * What an id may hold: letters and digits of any script, and `_ . : -`. Block, prose and marker ids reach
 * the page's HTML attributes and selectors, so anything else (a quote, `<`, `>`) is never taken as an id.
 * A block with another id is an error block.
 */
export const SAFE_ID = /^(?!.*\p{Default_Ignorable_Code_Point})[\p{L}\p{N}\p{M}_.:-]+$/u;
/**
 * Whether `id` is a safe id: SAFE_ID, and in NFC, so an id and a twin that looks the same but is
 * spelled with other code points are never two ids (nor is one with an invisible character in it).
 */
export const isSafeId = (id: string) => SAFE_ID.test(id) && id === id.normalize('NFC');
const ID_LINE_RE = /^<!-- @id ([\p{L}\p{N}\p{M}_.:-]+) -->[ \t]*$/u;
const MARKER_RE = /^<!-- @sf-(comment|question)[\s-]/;
const STATUSES: readonly CommentStatus[] = ['open', 'applying', 'applied'];

const bare = (line: string) => line.replace(/\r?\n$/, '');
const isBlank = (line: string) => bare(line).trim() === '';

function startsParagraph(line: string): boolean {
  const b = bare(line);
  return b.trim() !== '' && !FENCE_RE.test(b) && !HEADING_RE.test(b) && !b.startsWith('<!--');
}

/** A parser that throws (e.g. a YAML alias bomb) fails only its own block. */
function parseBlock(kind: BlockKind, id: string, raw: string): Block {
  try {
    return parseBlockUnguarded(kind, id, raw);
  } catch (e) {
    const line = (e as { linePos?: { line?: number }[] })?.linePos?.[0]?.line ?? 1;
    const error = { line, message: e instanceof Error ? e.message : String(e) };
    switch (kind) {
      case 'flow':
        return { kind, id, raw, nodes: [], edges: [], error };
      case 'sequence':
        return { kind, id, raw, actors: [], items: [], error };
      case 'erd':
        return { kind, id, raw, tables: [], rels: [], error };
      case 'openapi':
        return { kind, id, raw, ops: [], error };
    }
  }
}

const safeOrEmpty = (id: string) => id === '' || isSafeId(id);

/** A block whose id is not a safe id: nothing in it is read, and it shows as a block that does not parse. */
function badIdBlock(kind: BlockKind, id: string, raw: string): Block {
  const error = { line: 1, message: 'the block id may hold only letters, digits and - _ . :' };
  switch (kind) {
    case 'flow':
      return { kind, id, raw, nodes: [], edges: [], error };
    case 'sequence':
      return { kind, id, raw, actors: [], items: [], error };
    case 'erd':
      return { kind, id, raw, tables: [], rels: [], error };
    case 'openapi':
      return { kind, id, raw, ops: [], error };
  }
}

function parseBlockUnguarded(kind: BlockKind, id: string, raw: string): Block {
  switch (kind) {
    case 'flow':
      return { kind, id, raw, ...parseFlow(raw) };
    case 'sequence':
      return { kind, id, raw, ...parseSeq(raw) };
    case 'erd':
      return { kind, id, raw, ...parseDbml(raw) };
    case 'openapi':
      return { kind, id, raw, ...parseOpenapi(raw) };
  }
}

function attrs(openTag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of openTag.matchAll(/([\w-]+)=(?:"([^"]*)"|(\S+))/g)) out.set(m[1]!, m[2] ?? m[3]!);
  return out;
}

// Marker text is escaped so nothing in it can close the marker or end it at a blank
// line: `&` → `&amp;`, `-->` → `--&gt;`, CR/LF → `&#13;` / `&#10;`.
const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/-->/g, '--&gt;').replace(/\r/g, '&#13;').replace(/\n/g, '&#10;');
const unescapeText = (s: string) =>
  s.replace(/&(amp|gt|#10|#13);/g, (_, e: string) => ({ amp: '&', gt: '>', '#10': '\n', '#13': '\r' })[e]!);

export function formatComment(c: Omit<Comment, 'raw'>): string {
  return `<!-- @sf-comment id=${c.id} target="${c.target.join(' ')}" at=${c.at} status=${c.status} -->${escapeText(c.text)}<!-- /@sf-comment -->`;
}

export function formatQuestion(q: Omit<Question, 'raw'>): string {
  return `<!-- @sf-question id=${q.id} for=${q.for} target="${q.target.join(' ')}" -->${escapeText(q.text)}<!-- /@sf-question -->`;
}

/**
 * Where a marker opening on line `i` may close: before the next blank line, fence
 * or marker, so an unclosed marker never swallows what follows it.
 */
function markerLimit(lines: string[], starts: number[], i: number, mdLength: number): number {
  for (let j = i + 1; j < lines.length; j++) {
    const b = bare(lines[j]!);
    if (b.trim() === '' || FENCE_RE.test(b) || MARKER_RE.test(b)) return starts[j]!;
  }
  return mdLength;
}

function parseMarker(kind: 'comment' | 'question', raw: string): Comment | Question {
  const openEnd = raw.indexOf('-->');
  const a = attrs(raw.slice(0, openEnd));
  const text = unescapeText(raw.slice(openEnd + 3, raw.length - `<!-- /@sf-${kind} -->`.length));
  const target = (a.get('target') ?? '').split(/\s+/).filter(Boolean);
  if (kind === 'question') return { id: a.get('id') ?? '', for: a.get('for') ?? '', target, text, raw };
  const status = a.get('status') as CommentStatus | undefined;
  return {
    id: a.get('id') ?? '',
    target,
    text,
    at: a.get('at') ?? '',
    status: status && STATUSES.includes(status) ? status : 'open',
    raw,
  };
}

export function parseDoc(md: string): DesignDoc {
  const lines = md.split(/(?<=\n)/);
  const starts: number[] = [];
  lines.reduce((at, line) => (starts.push(at), at + line.length), 0);

  const parts: Part[] = [];
  let text = '';
  let title = '';
  const push = (part: Part) => {
    if (text) parts.push({ type: 'text', text });
    text = '';
    parts.push(part);
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const b = bare(line);

    const fence = FENCE_RE.exec(b);
    if (fence) {
      const mark = fence[1]!;
      const closes = (l: string) => {
        const c = bare(l).trimEnd();
        return c.length >= mark.length && c[0] === mark[0] && /^(`+|~+)$/.test(c);
      };
      let j = i + 1;
      while (j < lines.length && !closes(lines[j]!)) j++;
      const [, kind, rest = ''] = /^\s*(\w+)(.*)$/.exec(fence[2]!) ?? [];
      const id = /(?:^|\s)id=(\S+)/.exec(rest)?.[1];
      if (kind && (BLOCK_KINDS as readonly string[]).includes(kind) && id) {
        text += line;
        const raw = lines.slice(i + 1, j).join('');
        const node = isSafeId(id) ? parseBlock(kind as BlockKind, id, raw) : badIdBlock(kind as BlockKind, id, raw);
        if (j >= lines.length) node.error = { line: Math.max(1, raw.split('\n').length), message: 'Unclosed ``` fence' };
        push({ type: 'node', node });
      } else {
        text += lines.slice(i, j).join('');
      }
      if (j < lines.length) text += lines[j];
      i = j + 1;
      continue;
    }

    const marker = MARKER_RE.exec(b);
    if (marker) {
      const kind = marker[1] as 'comment' | 'question';
      const closeTag = `<!-- /@sf-${kind} -->`;
      const close = md.slice(0, markerLimit(lines, starts, i, md.length)).indexOf(closeTag, starts[i]);
      if (close >= 0) {
        const end = close + closeTag.length;
        const raw = md.slice(starts[i], end);
        const parsed = parseMarker(kind, raw);
        // A marker whose id could not be one stays text, as an unknown comment does.
        if (!safeOrEmpty(parsed.id) || (kind === 'question' && !safeOrEmpty((parsed as Question).for))) {
          let j = i;
          while (j + 1 < lines.length && starts[j + 1]! <= end) j++;
          text += md.slice(starts[i], starts[j]! + lines[j]!.length);
          i = j + 1;
          continue;
        }
        push(kind === 'comment' ? { type: 'comment', comment: parsed as Comment } : { type: 'question', question: parsed as Question });
        let j = i;
        while (j + 1 < lines.length && starts[j + 1]! <= end) j++;
        text += md.slice(end, starts[j]! + lines[j]!.length);
        i = j + 1;
        continue;
      }
    }

    // An @id line whose id is not a safe one is not an @id line: it stays text.
    const idLine = ((m: RegExpExecArray | null) => (m && isSafeId(m[1]!) ? m : null))(ID_LINE_RE.exec(b));
    const head = idLine ? i + 1 : i;
    const headLine = lines[head];
    const heading = headLine === undefined ? null : HEADING_RE.exec(bare(headLine));
    if (headLine !== undefined && heading) {
      const depth = heading[1]!.length;
      const headingText = heading[2] ?? '';
      if (!idLine && depth === 1 && !title) {
        title = headingText;
        text += line;
        i++;
        continue;
      }
      const node: Prose = { type: 'h', id: idLine?.[1] ?? '', text: headingText, depth, raw: lines.slice(i, head + 1).join('') };
      push({ type: 'node', node });
      i = head + 1;
      continue;
    }
    if (headLine !== undefined && startsParagraph(headLine)) {
      let j = head + 1;
      while (j < lines.length && startsParagraph(lines[j]!)) j++;
      const body = lines.slice(head, j);
      const node: Prose = { type: 'p', id: idLine?.[1] ?? '', text: body.map(bare).join('\n'), raw: lines.slice(i, j).join('') };
      push({ type: 'node', node });
      i = j;
      continue;
    }

    if (b.startsWith('<!--') && !isBlank(line)) {
      let j = i;
      while (j < lines.length && !lines[j]!.includes('-->')) j++;
      j = Math.min(j, lines.length - 1);
      text += lines.slice(i, j + 1).join('');
      i = j + 1;
      continue;
    }

    text += line;
    i++;
  }
  if (text) parts.push({ type: 'text', text });

  const nodes: DocNode[] = [];
  const comments: Comment[] = [];
  const questions: Question[] = [];
  for (const p of parts) {
    if (p.type === 'node') nodes.push(p.node);
    else if (p.type === 'comment') comments.push(p.comment);
    else if (p.type === 'question') questions.push(p.question);
  }
  return { title, nodes, comments, questions, parts };
}

export function partSource(p: Part): string {
  switch (p.type) {
    case 'text':
      return p.text;
    case 'node':
      return p.node.raw;
    case 'comment': {
      const c = p.comment;
      return c.raw !== undefined && sameComment(c, parseMarker('comment', c.raw) as Comment) ? c.raw : formatComment(c);
    }
    case 'question': {
      const q = p.question;
      return q.raw !== undefined && sameQuestion(q, parseMarker('question', q.raw) as Question) ? q.raw : formatQuestion(q);
    }
  }
}

const sameTargets = (a: string[], b: string[]) => a.join(' ') === b.join(' ');
const sameComment = (a: Comment, b: Comment) =>
  a.id === b.id && sameTargets(a.target, b.target) && a.text === b.text && a.at === b.at && a.status === b.status;
const sameQuestion = (a: Question, b: Question) =>
  a.id === b.id && a.for === b.for && sameTargets(a.target, b.target) && a.text === b.text;

export function serializeDoc(doc: DesignDoc): string {
  return doc.parts.map(partSource).join('');
}
