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

const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const ID_LINE_RE = /^<!-- @id (\S+) -->[ \t]*$/;
const MARKER_RE = /^<!-- @sf-(comment|question)[\s-]/;
const STATUSES: readonly CommentStatus[] = ['open', 'applying', 'applied'];

const bare = (line: string) => line.replace(/\r?\n$/, '');
const isBlank = (line: string) => bare(line).trim() === '';

function startsParagraph(line: string): boolean {
  const b = bare(line);
  return b.trim() !== '' && !FENCE_RE.test(b) && !HEADING_RE.test(b) && !b.startsWith('<!--');
}

function parseBlock(kind: BlockKind, id: string, raw: string): Block {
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

function parseMarker(kind: 'comment' | 'question', raw: string): Comment | Question {
  const openEnd = raw.indexOf('-->');
  const a = attrs(raw.slice(0, openEnd));
  const text = raw.slice(openEnd + 3, raw.length - `<!-- /@sf-${kind} -->`.length);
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
        const node = parseBlock(kind as BlockKind, id, raw);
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
      const close = md.indexOf(closeTag, starts[i]);
      if (close >= 0) {
        const end = close + closeTag.length;
        const raw = md.slice(starts[i], end);
        const parsed = parseMarker(kind, raw);
        push(kind === 'comment' ? { type: 'comment', comment: parsed as Comment } : { type: 'question', question: parsed as Question });
        let j = i;
        while (j + 1 < lines.length && starts[j + 1]! <= end) j++;
        text += md.slice(end, starts[j]! + lines[j]!.length);
        i = j + 1;
        continue;
      }
    }

    const idLine = ID_LINE_RE.exec(b);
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
    case 'comment':
      return p.comment.raw;
    case 'question':
      return p.question.raw;
  }
}

export function serializeDoc(doc: DesignDoc): string {
  return doc.parts.map(partSource).join('');
}
