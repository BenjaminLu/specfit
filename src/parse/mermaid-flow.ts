// The Mermaid flowchart subset Specfit understands: a `flowchart`/`graph` header,
// nodes `id([start/end])`, `id[step]`, `id{{branch}}`, edges `-->` / `-.->` with an
// optional `|label|` (parallel edges get `~2`, `~3`, … on their id), and
// `%% @api <node> <METHOD> <path>` / `%% @from <node> <path>`.
// Anything else sets `error` on its line.

import type { BlockError, FlowBlock, FlowEdge, FlowNode } from '../model.ts';

type FlowFields = Pick<FlowBlock, 'nodes' | 'edges' | 'error' | 'fromCode' | 'fromPaths'>;

const NODE = String.raw`([A-Za-z_][\w-]*)(\(\[.*?\]\)|\{\{.*?\}\}|\[.*?\])?`;
const NODE_RE = new RegExp(`^${NODE}$`);
/** The longest line read: the patterns look for a label's end from each place it could be. */
const MAX_LINE = 2000;
const EDGE_RE = new RegExp(`^${NODE}\\s*(-->|-\\.->)\\s*(?:\\|([^|]*)\\|\\s*)?${NODE}$`);

type Shape = 'stadium' | 'branch' | 'step';

function shapeOf(decor: string): { shape: Shape; label: string } {
  if (decor.startsWith('([')) return { shape: 'stadium', label: unquote(decor.slice(2, -2)) };
  if (decor.startsWith('{{')) return { shape: 'branch', label: unquote(decor.slice(2, -2)) };
  return { shape: 'step', label: unquote(decor.slice(1, -1)) };
}

function unquote(s: string): string {
  const t = s.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

export function parseFlow(raw: string): FlowFields {
  const nodes = new Map<string, { id: string; label: string; shape: Shape; api?: string }>();
  const edges: FlowEdge[] = [];
  const fromCode = new Set<string>();
  const fromPaths = new Map<string, string>();
  const apis: [string, string][] = [];
  /** Edges seen per `e:<from>-<to>`; parallel edges become `e:a-b~2`, `e:a-b~3`, … */
  const parallel = new Map<string, number>();
  const fail = (error: BlockError): FlowFields => ({ nodes: [], edges: [], error });

  const node = (id: string, decor: string | undefined) => {
    const existing = nodes.get(id);
    if (decor) {
      const { shape, label } = shapeOf(decor);
      if (existing) Object.assign(existing, { shape, label });
      else nodes.set(id, { id, label, shape });
    } else if (!existing) {
      nodes.set(id, { id, label: id, shape: 'step' });
    }
  };

  let header = false;
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, '').trim();
    if (line === '') continue;
    if (line.startsWith('%%')) {
      const ann = /^%%\s*@(api|from)\s+(.*)$/.exec(line);
      if (!ann) continue;
      const [, tag, rest] = ann as unknown as [string, string, string];
      if (tag === 'api') {
        const m = /^([\w-]+)\s+([A-Za-z]+)\s+(\S+)$/.exec(rest);
        if (!m) return fail({ line: i + 1, message: 'Expected `%% @api <node> <METHOD> <path>`' });
        apis.push([m[1]!, `${m[2]!.toUpperCase()} ${m[3]}`]);
      } else {
        const m = /^([\w-]+)\s+(\S.*)$/.exec(rest);
        if (!m) return fail({ line: i + 1, message: 'Expected `%% @from <node> <path>`' });
        fromCode.add(m[1]!);
        fromPaths.set(m[1]!, m[2]!.trim());
      }
      continue;
    }
    if (!header) {
      if (!/^(flowchart|graph)(\s+(LR|RL|TD|TB|BT))?$/.test(line)) {
        return fail({ line: i + 1, message: 'Expected a `flowchart` header' });
      }
      header = true;
      continue;
    }
    if (line.length > MAX_LINE) return fail({ line: i + 1, message: `This flowchart line is longer than ${MAX_LINE} characters` });
    const e = EDGE_RE.exec(line);
    if (e) {
      const [, from, fromDecor, arrow, label, to, toDecor] = e as unknown as (string | undefined)[];
      node(from!, fromDecor);
      node(to!, toDecor);
      const base = `e:${from}-${to}`;
      const n = (parallel.get(base) ?? 0) + 1;
      parallel.set(base, n);
      const edge: FlowEdge = { id: n === 1 ? base : `${base}~${n}`, from: from!, to: to! };
      if (label !== undefined && label.trim() !== '') edge.label = unquote(label);
      if (arrow === '-.->') edge.dashed = true;
      edges.push(edge);
      continue;
    }
    const n = NODE_RE.exec(line);
    if (n) {
      node(n[1]!, n[2]);
      continue;
    }
    return fail({ line: i + 1, message: `Unsupported flowchart line: ${line}` });
  }
  if (!header) return fail({ line: 1, message: 'Expected a `flowchart` header' });

  for (const [id, api] of apis) {
    const n = nodes.get(id);
    if (n) n.api = api;
  }
  const hasIncoming = new Set(edges.map(e => e.to));
  const out: FlowNode[] = [...nodes.values()].map(({ shape, ...rest }) => ({
    ...rest,
    shape: shape === 'stadium' ? (hasIncoming.has(rest.id) ? 'end' : 'start') : shape,
  }));
  return { nodes: out, edges, ...(fromCode.size ? { fromCode, fromPaths } : {}) };
}
