// The typed model of a design.md. `parts` keeps the document's exact byte order so
// serializeDoc(parseDoc(md)) === md; `nodes`, `comments` and `questions` are views
// onto the same objects.

export type Kind = 'prose' | 'flow' | 'sequence' | 'erd' | 'openapi';

export interface DesignDoc {
  title: string;
  nodes: DocNode[];
  comments: Comment[];
  questions: Question[];
  parts: Part[];
}

export type Part =
  | { type: 'text'; text: string }
  | { type: 'node'; node: DocNode }
  | { type: 'comment'; comment: Comment }
  | { type: 'question'; question: Question };

export type DocNode = Prose | Block;

export interface Prose {
  type: 'h' | 'p';
  /** '' when the source has no `<!-- @id … -->` line; assignIds fills it. */
  id: string;
  text: string;
  depth?: number;
  /** Exact source, including the `<!-- @id … -->` line. */
  raw: string;
}

export interface BlockError {
  /** 1-based, relative to the first line of the block's content. */
  line: number;
  message: string;
}

interface BlockBase {
  id: string;
  /** Exact content between the fences. */
  raw: string;
  error?: BlockError;
  /** Element ids derived from existing code (`from: …`). */
  fromCode?: Set<string>;
}

export interface FlowNode {
  id: string;
  label: string;
  shape: 'start' | 'end' | 'step' | 'branch';
  api?: string;
}

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface FlowBlock extends BlockBase {
  kind: 'flow';
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface SeqActor {
  id: string;
  label: string;
}

export type SeqItem =
  | { type: 'msg'; id: string; from: string; to: string; label: string; ret: boolean; api?: string; note?: string }
  | { type: 'alt'; id: string; branches: { cond: string; items: SeqItem[] }[] };

export interface SeqBlock extends BlockBase {
  kind: 'sequence';
  actors: SeqActor[];
  items: SeqItem[];
}

export interface ErdField {
  name: string;
  type: string;
  pk?: boolean;
  fk?: string;
  enumValues?: string[];
  default?: string;
}

export interface ErdTable {
  id: string;
  fields: ErdField[];
}

export interface ErdRel {
  id: string;
  from: string;
  to: string;
}

export interface ErdBlock extends BlockBase {
  kind: 'erd';
  tables: ErdTable[];
  rels: ErdRel[];
}

export interface ApiParam {
  name: string;
  in: string;
  type: string;
}

export interface ApiField {
  name: string;
  type: string;
}

export interface ApiOp {
  /** operationId; '' when missing (assignIds fills it). */
  id: string;
  method: string;
  path: string;
  summary: string;
  tables: string[];
  params: ApiParam[];
  body: ApiField[] | null;
  responses: { code: number; desc: string }[];
}

export interface ApiBlock extends BlockBase {
  kind: 'openapi';
  ops: ApiOp[];
}

export type Block = FlowBlock | SeqBlock | ErdBlock | ApiBlock;

export type CommentStatus = 'open' | 'applying' | 'applied';

export interface Comment {
  id: string;
  target: string[];
  text: string;
  at: string;
  status: CommentStatus;
  /** Exact source of the marker as parsed; absent on a new comment. Emitted only while the fields above still match it. */
  raw?: string;
}

export interface Question {
  id: string;
  for: string;
  target: string[];
  text: string;
  /** As on Comment. */
  raw?: string;
}

export interface ElementRef {
  kind: Kind;
  blockId: string;
  elementId: string;
  label: string;
}

export const isBlock = (n: DocNode): n is Block => 'kind' in n;
