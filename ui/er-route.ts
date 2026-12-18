// How an ER relation finds its way from one table to another without crossing a
// third: a line leaves a table's side, runs only through the space between
// tables, and turns at right angles. The candidate lines are each table's edges
// pushed out by PAD and the middles between them; the cheapest path on that grid
// wins, a turn costing as much as BEND px, and a stretch another relation already
// took costing SHARED px more, so two relations do not run on top of each other,
// and crossing one costing CROSS px, so a line goes round the others when it can.

import type { Box } from './layout-er.ts';

export interface Pt {
  x: number;
  y: number;
}

export interface End {
  box: Box;
  /** The field's row, where the line meets the table. */
  y: number;
}

export interface Route {
  /** From the edge of the first table to the edge of the second, corners only. */
  pts: Pt[];
  /** The side each end leaves its table by: -1 left, 1 right. */
  from: -1 | 1;
  to: -1 | 1;
}

export const PAD = 18;
const BEND = 60;
const SHARED = 400;
const CROSS = 200;

type Dir = 0 | 1 | 2 | 3; // right, down, left, up
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/** Stretches already taken, so the next relation keeps out of them. */
export class Taken {
  private segs: { a: Pt; b: Pt }[] = [];
  add(pts: Pt[]): void {
    for (let i = 1; i < pts.length; i++) this.segs.push({ a: pts[i - 1]!, b: pts[i]! });
  }
  /** How many stretches already taken the step a..b crosses at right angles. */
  crossings(a: Pt, b: Pt): number {
    let n = 0;
    for (const s of this.segs) {
      if (a.y === b.y && s.a.x === s.b.x) {
        if (s.a.x > Math.min(a.x, b.x) && s.a.x <= Math.max(a.x, b.x) && a.y > Math.min(s.a.y, s.b.y) && a.y < Math.max(s.a.y, s.b.y)) n++;
      } else if (a.x === b.x && s.a.y === s.b.y) {
        if (s.a.y > Math.min(a.y, b.y) && s.a.y <= Math.max(a.y, b.y) && a.x > Math.min(s.a.x, s.b.x) && a.x < Math.max(s.a.x, s.b.x)) n++;
      }
    }
    return n;
  }
  /** The length of a..b that runs along a stretch already taken. */
  overlap(a: Pt, b: Pt): number {
    let n = 0;
    for (const s of this.segs) {
      if (a.y === b.y && s.a.y === s.b.y && Math.abs(a.y - s.a.y) < 4) n += cover(a.x, b.x, s.a.x, s.b.x);
      else if (a.x === b.x && s.a.x === s.b.x && Math.abs(a.x - s.a.x) < 4) n += cover(a.y, b.y, s.a.y, s.b.y);
    }
    return n;
  }
}

function cover(a1: number, a2: number, b1: number, b2: number): number {
  return Math.max(0, Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2)));
}

const uniq = (v: number[]) => [...new Set(v.map(n => Math.round(n)))].sort((a, b) => a - b);

/** Whether the open stretch a..b passes through a table (pushed out a little less than PAD). */
function blocked(a: Pt, b: Pt, boxes: Box[]): boolean {
  const m = PAD - 3;
  for (const r of boxes) {
    const l = r.x - m;
    const rt = r.x + r.w + m;
    const t = r.y - m;
    const bt = r.y + r.h + m;
    if (a.y === b.y) {
      if (a.y > t && a.y < bt && Math.max(a.x, b.x) > l && Math.min(a.x, b.x) < rt) return true;
    } else if (a.x > l && a.x < rt && Math.max(a.y, b.y) > t && Math.min(a.y, b.y) < bt) return true;
  }
  return false;
}

function inside(p: Pt, boxes: Box[]): boolean {
  return boxes.some(r => p.x > r.x - PAD + 3 && p.x < r.x + r.w + PAD - 3 && p.y > r.y - PAD + 3 && p.y < r.y + r.h + PAD - 3);
}

interface Grid {
  xs: number[];
  ys: number[];
  /** Whether the step from a point to its neighbour on the right (h) or below (v) is open. */
  h: Uint8Array;
  v: Uint8Array;
}

function grid(boxes: Box[], extra: Pt[]): Grid {
  const mids = (v: number[]) => v.slice(1).map((n, i) => (n + v[i]!) / 2);
  let xs = uniq([...boxes.flatMap(r => [r.x - PAD, r.x + r.w + PAD]), ...extra.map(p => p.x)]);
  let ys = uniq([...boxes.flatMap(r => [r.y - PAD, r.y + r.h + PAD]), ...extra.map(p => p.y)]);
  // and a ring outside everything, so a line can come round to the side it started from
  xs = uniq([...xs, ...mids(xs), xs[0]! - PAD, xs.at(-1)! + PAD]);
  ys = uniq([...ys, ...mids(ys), ys[0]! - PAD, ys.at(-1)! + PAD]);
  const W = xs.length;
  const H = ys.length;
  const h = new Uint8Array(W * H);
  const v = new Uint8Array(W * H);
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const p = { x: xs[i]!, y: ys[j]! };
      if (i + 1 < W) h[j * W + i] = blocked(p, { x: xs[i + 1]!, y: p.y }, boxes) ? 0 : 1;
      if (j + 1 < H) v[j * W + i] = blocked(p, { x: p.x, y: ys[j + 1]! }, boxes) ? 0 : 1;
    }
  return { xs, ys, h, v };
}

/**
 * The cheapest right-angled path on the grid from any of `starts` (leaving in its
 * direction) to any of `ends` (arriving in its direction), and which pair it joined.
 */
function search(g: Grid, starts: { p: Pt; d: Dir }[], ends: { p: Pt; d: Dir }[], taken: Taken): { pts: Pt[]; start: number; end: number } | null {
  const { xs, ys, h, v } = g;
  const W = xs.length;
  const H = ys.length;
  const cellOf = (p: Pt) => ys.indexOf(Math.round(p.y)) * W + xs.indexOf(Math.round(p.x));
  const dist = new Float64Array(W * H * 4).fill(Infinity);
  const prev = new Int32Array(W * H * 4).fill(-1);
  const goal = new Map(ends.map((e, n) => [cellOf(e.p) * 4 + e.d, n]));
  const origin = new Map<number, number>();
  const open = new Heap();
  starts.forEach((st, n) => {
    const k = cellOf(st.p) * 4 + st.d;
    dist[k] = 0;
    origin.set(k, n);
    open.push(0, k);
  });
  while (open.size) {
    const [c, s] = open.pop();
    if (c > dist[s]!) continue;
    const d = (s % 4) as Dir;
    const cell = (s - d) / 4;
    const end = goal.get(s);
    if (end !== undefined) {
      const pts: Pt[] = [];
      let q = s;
      for (; prev[q] !== -1; q = prev[q]!) pts.unshift({ x: xs[((q - (q % 4)) / 4) % W]!, y: ys[Math.floor((q - (q % 4)) / 4 / W)]! });
      pts.unshift({ x: xs[((q - (q % 4)) / 4) % W]!, y: ys[Math.floor((q - (q % 4)) / 4 / W)]! });
      return { pts, start: origin.get(q)!, end };
    }
    const i = cell % W;
    const j = (cell - i) / W;
    for (const nd of [0, 1, 2, 3] as Dir[]) {
      if ((nd + 2) % 4 === d) continue; // no turning back
      const ni = i + DX[nd]!;
      const nj = j + DY[nd]!;
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const open1 = nd === 0 ? h[cell] : nd === 2 ? h[cell - 1] : nd === 1 ? v[cell] : v[cell - W];
      if (!open1) continue;
      const p = { x: xs[i]!, y: ys[j]! };
      const q = { x: xs[ni]!, y: ys[nj]! };
      const len = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
      const nc = c + len + (nd === d ? 0 : BEND) + taken.overlap(p, q) * (SHARED / 100) + taken.crossings(p, q) * CROSS;
      const nk = (nj * W + ni) * 4 + nd;
      if (nc < dist[nk]!) {
        dist[nk] = nc;
        prev[nk] = s;
        open.push(nc, nk);
      }
    }
  }
  return null;
}

/** A binary min-heap of (cost, state): the search runs on every frame of a drag. */
class Heap {
  private c: number[] = [];
  private s: number[] = [];
  get size(): number {
    return this.c.length;
  }
  push(cost: number, state: number): void {
    const { c, s } = this;
    let i = c.length;
    c.push(cost);
    s.push(state);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (c[p]! <= c[i]!) break;
      [c[p], c[i]] = [c[i]!, c[p]!];
      [s[p], s[i]] = [s[i]!, s[p]!];
      i = p;
    }
  }
  pop(): [number, number] {
    const { c, s } = this;
    const top: [number, number] = [c[0]!, s[0]!];
    const lc = c.pop()!;
    const ls = s.pop()!;
    if (c.length) {
      c[0] = lc;
      s[0] = ls;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < c.length && c[l]! < c[m]!) m = l;
        if (r < c.length && c[r]! < c[m]!) m = r;
        if (m === i) break;
        [c[m], c[i]] = [c[i]!, c[m]!];
        [s[m], s[i]] = [s[i]!, s[m]!];
        i = m;
      }
    }
    return top;
  }
}

/** Drop points that do not turn. */
function corners(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const n = out.length;
    if (n && out[n - 1]!.x === p.x && out[n - 1]!.y === p.y) continue;
    if (n >= 2) {
      const a = out[n - 2]!;
      const b = out[n - 1]!;
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) out[n - 1] = p;
      else out.push(p);
    } else out.push(p);
  }
  return out;
}

/**
 * The path of one relation, out of either side of one table into either side of
 * the other; null when every way is shut (a table enclosed by others), and the
 * caller draws it straight.
 */
export function route(from: End, to: End, boxes: Box[], taken: Taken): Route | null {
  const sides = [1, -1] as const;
  const edge = (b: Box, side: 1 | -1) => (side === 1 ? b.x + b.w : b.x);
  const starts = sides.map(fs => ({ side: fs, p: { x: edge(from.box, fs) + fs * PAD, y: from.y }, d: (fs === 1 ? 0 : 2) as Dir })).filter(s => !inside(s.p, boxes));
  // arriving towards the table
  const ends = sides.map(ts => ({ side: ts, p: { x: edge(to.box, ts) + ts * PAD, y: to.y }, d: (ts === 1 ? 2 : 0) as Dir })).filter(e => !inside(e.p, boxes));
  if (!starts.length || !ends.length) return null;
  const found = search(grid(boxes, [...starts, ...ends].map(e => e.p)), starts, ends, taken);
  if (!found) return null;
  const fs = starts[found.start]!.side;
  const ts = ends[found.end]!.side;
  const pts = corners([{ x: edge(from.box, fs), y: from.y }, ...found.pts, { x: edge(to.box, ts), y: to.y }]);
  taken.add(pts);
  return { pts, from: fs, to: ts };
}

/** The path as SVG, its corners rounded. */
export function pathD(pts: Pt[], r = 8): string {
  let d = `M${pts[0]!.x} ${pts[0]!.y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1]!;
    const c = pts[i]!;
    const n = pts[i + 1]!;
    const k = Math.min(r, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const ux = Math.sign(c.x - p.x);
    const uy = Math.sign(c.y - p.y);
    const vx = Math.sign(n.x - c.x);
    const vy = Math.sign(n.y - c.y);
    d += `L${c.x - ux * k} ${c.y - uy * k}Q${c.x} ${c.y} ${c.x + vx * k} ${c.y + vy * k}`;
  }
  const z = pts[pts.length - 1]!;
  return `${d}L${z.x} ${z.y}`;
}

/** Where a label `need` px long fits: the middle of the longest level stretch with room for it, or else of the longest stretch. */
export function labelAt(pts: Pt[], need: number): { x: number; y: number; level: boolean } {
  let best = { len: -1, i: 1, level: false };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const level = a.y === b.y;
    const raw = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const len = raw + (level && raw >= need ? 1e6 : 0);
    if (len > best.len) best = { len, i, level };
  }
  const a = pts[best.i - 1]!;
  const b = pts[best.i]!;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, level: best.level };
}
