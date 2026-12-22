// The typed model of a design.md. `parts` keeps the document's exact byte order so
// serializeDoc(parseDoc(md)) === md; `nodes`, `comments` and `questions` are views
// onto the same objects.

export type Kind = 'prose' | 'flow' | 'sequence' | 'erd' | 'openapi' | 'redis';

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
  /** For each element in fromCode, the path its mark names, as written ('' when it names none). */
  fromPaths?: Map<string, string>;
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

/** A JSON Schema object as written in the OpenAPI block; it may hold a `$ref`. */
export type JsonSchema = Record<string, unknown>;

export interface ApiParam {
  name: string;
  in: string;
  type: string;
  required?: boolean;
  description?: string;
  schema?: JsonSchema;
  example?: unknown;
}

/** A response header, or a header the signing scheme requires. */
export interface ApiHeader {
  name: string;
  description?: string;
  schema?: JsonSchema;
  example?: unknown;
}

export interface ApiField {
  name: string;
  type: string;
}

export interface ApiResponse {
  code: number;
  desc: string;
  /** The JSON body's schema; absent when the response has only a description. */
  schema?: JsonSchema;
  /** The media type's `example`; its fields override the schema's. */
  example?: unknown;
  headers?: ApiHeader[];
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
  /** The JSON request body's schema, when there is one. */
  bodySchema?: JsonSchema;
  responses: ApiResponse[];
  /** False when the operation opts out of the document's `security` (`security: []`). */
  signed?: boolean;
}

/** `components/securitySchemes.<name>.x-signature`: how a request is signed. */
export interface ApiSignature {
  scheme: string;
  /** The header that carries the signature (the scheme's `name`). */
  signatureHeader: string;
  algorithm: string;
  encoding: string;
  windowSeconds?: number;
  /** A secret for the worked example only. */
  exampleSecret?: string;
  headers: ApiHeader[];
  /** Parts joined with "\n": `method`, `path`, `query`, `body-sha256`, or a header name. */
  stringToSign: string[];
  errors: { code: string; message: string }[];
}

export interface ApiBlock extends BlockBase {
  kind: 'openapi';
  ops: ApiOp[];
  title?: string;
  version?: string;
  /** `servers[0].url`. */
  server?: string;
  /** `components/schemas`. */
  schemas?: Record<string, JsonSchema>;
  /** The scheme named by the document's `security`, when it has `x-signature`. */
  signature?: ApiSignature;
}

/** Who touches a key besides an API operation: a scheduled job or another service. */
export interface RedisActor {
  name: string;
  kind: 'job' | 'service';
  note?: string;
}

/** A hash field, a zset's `member` / `score`, a stream entry field, or a string's `value`. */
export interface RedisField {
  name: string;
  type: string;
  meaning: string;
  example: string;
}

/** A write or a read: who (an operationId or an actor's name), the command, and the field it touches ('' for the whole key). */
export interface RedisEdge {
  by: string;
  cmd: string;
  field: string;
}

export const REDIS_TYPES = ['string', 'hash', 'list', 'set', 'zset', 'stream'] as const;

export interface RedisKey {
  /** The key pattern, `class:{class_id}:seats`; it is the element id. */
  key: string;
  type: (typeof REDIS_TYPES)[number];
  ttl: string;
  fields: RedisField[];
  /** An ER `table.column` (or `table`) the data comes from. */
  source?: string;
  invalidate?: string;
  writes: RedisEdge[];
  reads: RedisEdge[];
}

export interface RedisBlock extends BlockBase {
  kind: 'redis';
  actors: RedisActor[];
  keys: RedisKey[];
}

export type Block = FlowBlock | SeqBlock | ErdBlock | ApiBlock | RedisBlock;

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

/** Every element of a block: each key, then each of its fields as `key.field`. */
export const redisElements = (keys: RedisKey[]): [string, string][] =>
  keys.flatMap((k): [string, string][] => [[k.key, `${k.key} ${k.type.toUpperCase()}`], ...k.fields.map((f): [string, string] => [`${k.key}.${f.name}`, `${k.key} · ${f.name}${f.type ? ` ${f.type}` : ''}`])]);

export const isBlock = (n: DocNode): n is Block => 'kind' in n;

/** A title as it reads: Markdown's backslash escapes (`\[Draft\]`, from an import) taken off. */
export const plainTitle = (title: string) => title.replace(/\\([!-/:-@[-`{-~])/g, '$1');
