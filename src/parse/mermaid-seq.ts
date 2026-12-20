// The Mermaid sequenceDiagram subset Specfit understands: `participant`/`actor`
// (with `as` labels), messages `->>` `-->>` `->` `-->`, `Note over|left of|right of`
// (attached to the message before it), `alt` / `else` / `end`, and annotation lines
// `%% @id <id>`, `%% @api <METHOD> <path>`, `%% @from <path>` that apply to the next
// participant, message or alt and are dropped on any other statement. Anything
// else, or an element id used twice, sets `error` on its line.

import type { BlockError, SeqActor, SeqBlock, SeqItem } from '../model.ts';
import { isSafeId } from './safe-id.ts';

type SeqFields = Pick<SeqBlock, 'actors' | 'items' | 'error' | 'fromCode' | 'fromPaths'>;

/** A message or alt that has no `%% @id` line: 0-based line index and indentation. */
export interface Idless {
  line: number;
  indent: string;
  type: 'msg' | 'alt';
}

const PARTICIPANT_RE = /^(participant|actor)\s+([\w-]+?)(?:\s+as\s+(.+))?$/;
const MSG_RE = /^([\w-]+?)\s*(-->>|->>|-->|->)\s*([\w-]+?)\s*:\s*(.*)$/;
const NOTE_RE = /^Note\s+(?:over|left of|right of)\s+[\w-]+(?:\s*,\s*[\w-]+)?\s*:\s*(.*)$/i;

export function scanSeq(raw: string): { fields: SeqFields; idless: Idless[] } {
  const actors: SeqActor[] = [];
  const actorIdByName = new Map<string, string>();
  const fromCode = new Set<string>();
  const fromPaths = new Map<string, string>();
  const markFrom = (id: string, path: string) => {
    fromCode.add(id);
    fromPaths.set(id, path);
  };
  const idless: Idless[] = [];
  const root: SeqItem[] = [];
  const stack: { alt: Extract<SeqItem, { type: 'alt' }>; items: SeqItem[] }[] = [];
  let current = root;
  /** Annotation lines seen since the last statement; they belong to the next statement only. */
  type Pending = { id?: string; idLine?: number; api?: string; from?: string };
  let pending: Pending = {};
  const seen = new Set<string>();
  let duplicate: BlockError | undefined;
  const fail = (error: BlockError) => ({ fields: { actors: [], items: [], error }, idless: [] });

  /** Records an element id; the second use of an id is the block's error. */
  const claim = (id: string, line: number) => {
    if (seen.has(id)) duplicate ??= { line, message: `duplicate id ${id}` };
    seen.add(id);
  };

  const actor = (name: string, line: number, label = name, ann: Pending = {}) => {
    const known = actorIdByName.get(name);
    if (known !== undefined) return known;
    const id = ann.id ?? name;
    claim(id, ann.idLine ?? line);
    actorIdByName.set(name, id);
    actors.push({ id, label });
    if (ann.from !== undefined) markFrom(id, ann.from);
    return id;
  };

  let header = false;
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const full = lines[i]!.replace(/\r$/, '');
    const line = full.trim();
    const indent = full.slice(0, full.length - full.trimStart().length);
    if (line === '') continue;
    if (line.startsWith('%%')) {
      const tagged = /^%%\s*@(id|api|from)\s+(.*)$/.exec(line);
      if (!tagged) continue;
      const tag = tagged[1]!;
      const rest = tagged[2]!.trim();
      // An id that is not a safe one is taken as missing.
      if (tag === 'id') pending = isSafeId(rest) ? { ...pending, id: rest, idLine: i + 1 } : pending;
      else if (tag === 'from') pending.from = rest;
      else {
        const m = /^([A-Za-z]+)\s+(\S+)$/.exec(rest);
        if (!m) return fail({ line: i + 1, message: 'Expected `%% @api <METHOD> <path>`' });
        pending.api = `${m[1]!.toUpperCase()} ${m[2]}`;
      }
      continue;
    }
    if (!header) {
      if (line !== 'sequenceDiagram') return fail({ line: i + 1, message: 'Expected a `sequenceDiagram` header' });
      header = true;
      continue;
    }

    const ann = pending;
    pending = {};
    const p = PARTICIPANT_RE.exec(line);
    const m = p ? null : MSG_RE.exec(line);
    const note = p || m ? null : NOTE_RE.exec(line);
    if (p) {
      if (actorIdByName.has(p[2]!)) return fail({ line: i + 1, message: `Participant ${p[2]} is declared twice` });
      actor(p[2]!, i + 1, p[3]?.trim() ?? p[2]!, ann);
    } else if (m) {
      const msg: SeqItem = {
        type: 'msg',
        id: ann.id ?? '',
        from: actor(m[1]!, i + 1),
        to: actor(m[3]!, i + 1),
        label: m[4]!.trim(),
        ret: m[2]!.startsWith('--'),
      };
      if (ann.api) msg.api = ann.api;
      if (ann.id === undefined) idless.push({ line: i, indent, type: 'msg' });
      else {
        claim(ann.id, ann.idLine!);
        if (ann.from !== undefined) markFrom(ann.id, ann.from);
      }
      current.push(msg);
    } else if (note) {
      const last = current[current.length - 1];
      if (last?.type === 'msg') last.note = note[1]!.trim();
    } else if (/^alt(\s|$)/.test(line)) {
      const alt: SeqItem = { type: 'alt', id: ann.id ?? '', branches: [{ cond: line.slice(3).trim(), items: [] }] };
      if (ann.id === undefined) idless.push({ line: i, indent, type: 'alt' });
      else claim(ann.id, ann.idLine!);
      current.push(alt);
      stack.push({ alt, items: current });
      current = alt.branches[0]!.items;
    } else if (/^else(\s|$)/.test(line)) {
      const top = stack[stack.length - 1];
      if (!top) return fail({ line: i + 1, message: '`else` outside an `alt`' });
      const branch = { cond: line.slice(4).trim(), items: [] as SeqItem[] };
      top.alt.branches.push(branch);
      current = branch.items;
    } else if (line === 'end') {
      const top = stack.pop();
      if (!top) return fail({ line: i + 1, message: '`end` without an `alt`' });
      current = top.items;
    } else {
      return fail({ line: i + 1, message: `Unsupported sequenceDiagram line: ${line}` });
    }
  }
  if (!header) return fail({ line: 1, message: 'Expected a `sequenceDiagram` header' });
  if (stack.length) return fail({ line: lines.length, message: '`alt` without `end`' });
  if (duplicate) return fail(duplicate);
  return { fields: { actors, items: root, ...(fromCode.size ? { fromCode, fromPaths } : {}) }, idless };
}

export function parseSeq(raw: string): SeqFields {
  return scanSeq(raw).fields;
}

/** Adds `%% @id` lines for messages and alts that lack one. `nextId` picks each new id. */
export function addSeqIds(raw: string, nextId: (type: Idless['type']) => string): { raw: string; ids: string[] } {
  const { idless } = scanSeq(raw);
  if (!idless.length) return { raw, ids: [] };
  const lines = raw.split('\n');
  const ids: string[] = [];
  const inserts = idless.map(x => {
    const id = nextId(x.type);
    ids.push(id);
    return { ...x, id };
  });
  for (const x of [...inserts].reverse()) lines.splice(x.line, 0, `${x.indent}%% @id ${x.id}`);
  return { raw: lines.join('\n'), ids };
}
