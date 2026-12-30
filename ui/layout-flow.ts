// A flow with many branches and loops, laid out to be read like text: the main path runs
// down, the outcomes of a step stand to its right, and no two lines ever cross. Each step
// is drawn once, where the path first reaches it; every other edge into it ends in a small
// reference to it instead of a long line across the diagram.

import type { FlowBlock, FlowEdge, FlowNode } from '../src/model.ts';
import { trunc, tw } from './util.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}
/** An edge as drawn: its line, its label, and the reference it ends in when its step is drawn elsewhere. */
export interface TreeEdge {
  edge: FlowEdge;
  d: string;
  /** The whole line, without the gap for the label: what the pointer hits. */
  hit: string;
  label: { x: number; y: number; lines: string[] } | null;
  ref: (Box & { to: string }) | null;
}
export interface FlowTree {
  w: number;
  h: number;
  nodes: Map<string, Box>;
  edges: TreeEdge[];
}

const LINE = 18;
const LABEL_LINE = 16;
const REF_H = 28;
const ROW_GAP = 14;
const PAD = 26;
/** A side branch this deep runs down as a path of its own. */
const DEEP = 4;

/** More edges than this beyond a plain tree, and lines between columns stop being readable. */
export const isTangled = (b: FlowBlock) => b.edges.length - b.nodes.length + 1 > 4;

/** An edge as the layout in columns draws it (ui/views/flow.ts); `label` is the box its text takes. */
export interface DrawnEdge {
  from: string;
  to: string;
  d: string;
  label: Rect | null;
}
export type Rect = Pick<Box, 'x' | 'y' | 'w' | 'h'>;

/** Points along a path of M, L, Q and C, at most 4 px apart on its straight parts. */
function pointsOf(d: string): [number, number][] {
  const out: [number, number][] = [];
  let at: [number, number] = [0, 0];
  for (const [, c, rest] of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const n = rest!.trim().split(/[\s,]+/).map(Number);
    const ps: [number, number][] = [at];
    for (let i = 0; i + 1 < n.length; i += 2) ps.push([n[i]!, n[i + 1]!]);
    const end = ps[ps.length - 1]!;
    if (c === 'M') out.push(end);
    else {
      const steps = Math.max(8, Math.ceil(Math.hypot(end[0] - at[0], end[1] - at[1]) / 4));
      for (let k = 1; k <= steps; k++) {
        // De Casteljau: a line, a quadratic or a cubic, by how many points it has.
        let q = ps;
        while (q.length > 1) q = q.slice(1).map((p, i): [number, number] => [q[i]![0] + ((p[0] - q[i]![0]) * k) / steps, q[i]![1] + ((p[1] - q[i]![1]) * k) / steps]);
        out.push(q[0]!);
      }
    }
    at = end;
  }
  return out;
}

const side = (a: [number, number], b: [number, number], p: [number, number]) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
const meet = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The box around a line, a little larger than it: only lines whose boxes meet are compared point by point. */
function around(pts: [number, number][]): Rect {
  let [x, y, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [u, v] of pts) [x, y, r, b] = [Math.min(x, u), Math.min(y, v), Math.max(r, u), Math.max(b, v)];
  return { x: x - 3, y: y - 3, w: r - x + 6, h: b - y + 6 };
}

/**
 * Whether a drawing in columns cannot be read: a line runs through a step, two lines cross or run along each other
 * (those that leave or enter the same step may share their way), or a label lies on a line, a step or another label.
 */
export function clashes(nodes: Map<string, Rect>, edges: DrawnEdge[]): boolean {
  const drawn = edges.map(e => {
    const pts = pointsOf(e.d);
    return { ...e, pts, box: around(pts) };
  });
  const hits = (r: Rect, pts: [number, number][]) => pts.some(([x, y]) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h);
  return drawn.some((e, i) => {
    for (const [id, r] of nodes) {
      if (id !== e.from && id !== e.to && meet(r, e.box) && hits(r, e.pts)) return true;
      if (e.label && meet(e.label, r)) return true;
    }
    return drawn.some((o, j) => {
      if (i === j) return false;
      if (e.label && ((meet(e.label, o.box) && hits(e.label, o.pts)) || (o.label && meet(e.label, o.label)))) return true;
      if (j < i || o.from === e.from || o.to === e.to || !meet(e.box, o.box)) return false;
      if (e.pts.some(([x, y]) => o.pts.some(([u, v]) => Math.abs(x - u) < 3 && Math.abs(y - v) < 3))) return true;
      return e.pts.slice(1).some((b, k) => {
        const a = e.pts[k]!;
        return o.pts.slice(1).some((q, m) => side(a, b, o.pts[m]!) * side(a, b, q) < 0 && side(o.pts[m]!, q, a) * side(o.pts[m]!, q, b) < 0);
      });
    });
  });
}

/** Like tw, with capitals at their own width: the labels of a flow are often codes such as RATE_LIMITED. */
const width = (s: string, size: number) => tw(s, size) + (s.match(/[A-Z_]/g)?.length ?? 0) * size * 0.13;

/** `s` in lines of at most `max` px, broken between words or between any two Chinese characters, and about as long as each other. */
export function wrapText(s: string, max: number, size: number): string[] {
  let best = fill(s, max, size);
  for (let w = max - 8; w > 40; w -= 8) {
    const next = fill(s, w, size);
    if (next.length > best.length) break;
    best = next;
  }
  return best;
}

function fill(s: string, max: number, size: number): string[] {
  const out = [''];
  for (const t of s.match(/[\w.:/-]+\s*|\s+|./gu) ?? []) {
    const last = out[out.length - 1]!;
    if (last && width((last + t).trim(), size) > max && !/^[\s，。、；：！？」』）》,.;:!?)\]]/.test(t)) out.push(t);
    else out[out.length - 1] = last + t;
  }
  return out.map(x => x.trim()).filter(Boolean);
}

const widest = (lines: string[], size: number) => Math.ceil(Math.max(0, ...lines.map(l => width(l, size))));

export function treeFlow(b: FlowBlock, narrow = false): FlowTree {
  const max = narrow ? 120 : 176;
  const labelMax = narrow ? 92 : 150;
  const trunk = narrow ? 14 : 22;
  const byId = new Map<string, FlowNode>(b.nodes.map(n => [n.id, n]));
  const out = new Map<string, FlowEdge[]>();
  for (const e of b.edges) if (byId.has(e.from) && byId.has(e.to)) out.set(e.from, [...(out.get(e.from) ?? []), e]);

  // Which edge draws each step: the first one a walk along the edges, in their order, comes by.
  const owner = new Map<string, string>();
  const size = new Map<string, number>();
  const seen = new Set<string>();
  const roots: string[] = [];
  const walk = (id: string): number => {
    seen.add(id);
    let n = 1;
    for (const e of out.get(id) ?? []) {
      if (seen.has(e.to)) continue;
      owner.set(e.to, e.id);
      n += walk(e.to);
    }
    size.set(id, n);
    return n;
  };
  const entered = new Set(b.edges.filter(e => e.from !== e.to).map(e => e.to));
  for (const n of [...b.nodes.filter(n => !entered.has(n.id)), ...b.nodes]) {
    if (seen.has(n.id)) continue;
    roots.push(n.id);
    walk(n.id);
  }

  const measure = (n: FlowNode) => {
    const lines = wrapText(n.label, max, 13.5);
    return { lines, w: Math.max(narrow ? 84 : 104, widest(lines, 13.5) + 34, n.api ? Math.ceil(tw(n.api, 11, true)) + 28 : 0), h: 20 + lines.length * LINE + (n.api ? 16 : 0) };
  };
  const nodes = new Map<string, Box>();
  const edges: TreeEdge[] = [];
  let right = 0;

  /** Draws a step with its top left at x, y, and all it owns; returns where that ends. */
  const place = (id: string, x: number, y: number): number => {
    const m = measure(byId.get(id)!);
    const box: Box = { x, y, ...m };
    nodes.set(id, box);
    right = Math.max(right, x + m.w);
    const mine = out.get(id) ?? [];
    const owned = mine.filter(e => owner.get(e.to) === e.id);
    const down = owned.reduce<FlowEdge | null>((a, e) => (size.get(e.to)! >= DEEP && (!a || size.get(e.to)! > size.get(a.to)!) ? e : a), null);
    const side = mine.filter(e => e !== down);
    const labels = new Map(mine.map(e => [e.id, wrapText(e.label ?? '', labelMax, 12.5)]));
    const lw = Math.max(0, ...side.map(e => widest(labels.get(e.id)!, 12.5)));
    const sx = x + m.w;
    const tx = sx + trunk;
    const cx = tx + (lw ? lw + 22 : 0) + (narrow ? 14 : 24);
    const cy = y + m.h / 2;
    let end = y + m.h;
    let top = y;
    side.forEach((e, i) => {
      const lines = labels.get(e.id)!;
      const lh = lines.length * LABEL_LINE;
      const isRef = !owned.includes(e);
      const to = byId.get(e.to)!;
      const h = isRef ? REF_H : measure(to).h;
      // The first outcome stands level with its step.
      if (!i) top = Math.max(y, cy - Math.max(h, lh) / 2);
      const ey = top + Math.max(h, lh) / 2;
      let ref: TreeEdge['ref'] = null;
      let bottom = ey + Math.max(h, lh) / 2;
      if (isRef) {
        const text = trunc(to.label, narrow ? 9 : 16);
        ref = { to: e.to, x: cx, y: ey - REF_H / 2, w: Math.ceil(tw(text, 12.5)) + 38, h: REF_H, lines: [text] };
        right = Math.max(right, ref.x + ref.w);
      } else bottom = Math.max(bottom, place(e.to, cx, ey - h / 2));
      const start = Math.abs(ey - cy) < 1 ? `M${sx + 1} ${ey}` : `M${sx + 1} ${cy}H${tx - 8}Q${tx} ${cy} ${tx} ${cy + 8}V${ey - 8}Q${tx} ${ey} ${tx + 8} ${ey}`;
      const from = tx + 12;
      edges.push({
        edge: e,
        hit: `${start}H${cx - 3}`,
        d: lines.length ? `${start}H${from}M${from + widest(lines, 12.5) + 8} ${ey}H${cx - 3}` : `${start}H${cx - 3}`,
        label: lines.length ? { x: from + 4, y: ey - lh / 2 + 12, lines } : null,
        ref,
      });
      end = Math.max(end, bottom);
      top = bottom + ROW_GAP;
    });
    if (down) {
      const lines = labels.get(down.id)!;
      // The steps of a path start at the same x, so the line between two is straight.
      const axis = x + 40;
      const dy = end + 34 + lines.length * LABEL_LINE;
      const d = `M${axis} ${y + m.h + 1}V${dy - 3}`;
      edges.push({ edge: down, d, hit: d, label: lines.length ? { x: axis + 10, y: dy - 12 - (lines.length - 1) * LABEL_LINE, lines } : null, ref: null });
      right = Math.max(right, axis + 10 + widest(lines, 12.5));
      end = place(down.to, x, dy);
    }
    return end;
  };

  let y = PAD;
  for (const id of roots) y = place(id, PAD, y) + 48;
  return { w: right + PAD, h: y - 48 + PAD, nodes, edges };
}
