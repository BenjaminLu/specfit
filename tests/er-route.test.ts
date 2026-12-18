import { describe, expect, test } from 'bun:test';
import { labelAt, pathD, route, Taken, type Pt } from '../ui/er-route.ts';
import type { Box } from '../ui/layout-er.ts';

/** Whether any stretch of the path passes through the inside of a box. */
function crosses(pts: Pt[], b: Box): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const c = pts[i]!;
    for (let k = 1; k < 20; k++) {
      const x = a.x + ((c.x - a.x) * k) / 20;
      const y = a.y + ((c.y - a.y) * k) / 20;
      if (x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h) return true;
    }
  }
  return false;
}

const right = (pts: Pt[]) => pts.slice(1).every((p, i) => p.x === pts[i]!.x || p.y === pts[i]!.y);

describe('an ER relation', () => {
  test('goes round a table that stands between the two it joins', () => {
    const a = { x: 40, y: 40, w: 200, h: 100 };
    const mid = { x: 410, y: 20, w: 200, h: 300 };
    const z = { x: 780, y: 40, w: 200, h: 100 };
    const r = route({ box: a, y: 90 }, { box: z, y: 90 }, [a, mid, z], new Taken())!;
    expect(r).not.toBeNull();
    expect(crosses(r.pts, mid)).toBe(false);
    expect(crosses(r.pts, a)).toBe(false);
    expect(crosses(r.pts, z)).toBe(false);
    expect(right(r.pts)).toBe(true);
    expect(r.pts[0]).toEqual({ x: 240, y: 90 });
    expect(r.pts.at(-1)).toEqual({ x: 780, y: 90 });
  });

  test('from a lower row to a table above it, round the one beside it', () => {
    const top = { x: 40, y: 40, w: 220, h: 120 };
    const far = { x: 900, y: 40, w: 220, h: 420 };
    const low = { x: 40, y: 330, w: 220, h: 140 };
    const near = { x: 430, y: 330, w: 200, h: 80 };
    const boxes = [top, far, low, near];
    const r = route({ box: near, y: 380 }, { box: far, y: 120 }, boxes, new Taken())!;
    for (const b of boxes) expect(crosses(r.pts, b)).toBe(false);
    const s = route({ box: low, y: 400 }, { box: far, y: 200 }, boxes, new Taken())!;
    for (const b of boxes) expect(crosses(s.pts, b)).toBe(false);
  });

  test('a table straight above another is joined on one side, not through either', () => {
    const a = { x: 40, y: 40, w: 200, h: 100 };
    const z = { x: 40, y: 220, w: 200, h: 100 };
    const r = route({ box: a, y: 90 }, { box: z, y: 260 }, [a, z], new Taken())!;
    expect(crosses(r.pts, a)).toBe(false);
    expect(crosses(r.pts, z)).toBe(false);
    expect(r.from).toBe(r.to);
  });

  test('a second relation along the same way keeps out of the first one\'s line', () => {
    const a = { x: 40, y: 40, w: 200, h: 200 };
    const mid = { x: 410, y: 20, w: 200, h: 300 };
    const z = { x: 780, y: 40, w: 200, h: 200 };
    const taken = new Taken();
    const boxes = [a, mid, z];
    const r1 = route({ box: a, y: 90 }, { box: z, y: 90 }, boxes, taken)!;
    const r2 = route({ box: a, y: 120 }, { box: z, y: 120 }, boxes, taken)!;
    const t = new Taken();
    t.add(r1.pts);
    let shared = 0;
    for (let i = 1; i < r2.pts.length; i++) shared += t.overlap(r2.pts[i - 1]!, r2.pts[i]!);
    expect(shared).toBeLessThan(40);
  });

  test('is drawn with rounded corners and labelled on a level stretch', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 300, y: 50 }];
    expect(pathD(pts)).toBe('M0 0L92 0Q100 0 100 8L100 42Q100 50 108 50L300 50');
    expect(labelAt(pts, 120)).toEqual({ x: 200, y: 50, level: true });
    // a level stretch too short for the label gives way to a longer upright one
    const up = [{ x: 0, y: 300 }, { x: 85, y: 300 }, { x: 85, y: 0 }, { x: 170, y: 0 }];
    expect(labelAt(up, 150)).toEqual({ x: 85, y: 150, level: false });
  });
});

test('twenty tables and their relations are routed in the time of a few frames', () => {
  const boxes: Box[] = [];
  for (let i = 0; i < 20; i++) boxes.push({ x: 40 + (i % 5) * 390, y: 40 + Math.floor(i / 5) * 400, w: 220, h: 100 + (i % 3) * 80 });
  const taken = new Taken();
  const t0 = performance.now();
  for (let i = 1; i < 20; i++) expect(route({ box: boxes[i]!, y: boxes[i]!.y + 60 }, { box: boxes[(i * 7) % 20]!, y: boxes[(i * 7) % 20]!.y + 60 }, boxes, taken)).not.toBeNull();
  expect(performance.now() - t0).toBeLessThan(150);
});

test('a relation goes round the far side of a table rather than across two other lines', () => {
  // the AML layout: two lines already enter risk_signal from the left
  const cat = { x: 40, y: 40, w: 175, h: 76 };
  const scan = { x: 330, y: 40, w: 157, h: 148 };
  const risk = { x: 634, y: 40, w: 171, h: 310 };
  const ev = { x: 40, y: 400, w: 165, h: 202 };
  const evs = { x: 330, y: 400, w: 185, h: 76 };
  const boxes = [cat, scan, risk, ev, evs];
  const taken = new Taken();
  route({ box: risk, y: 100 }, { box: scan, y: 78 }, boxes, taken);
  route({ box: risk, y: 207 }, { box: cat, y: 78 }, boxes, taken);
  route({ box: evs, y: 460 }, { box: ev, y: 440 }, boxes, taken);
  const before = new Taken();
  for (const [f, t] of [[{ box: risk, y: 100 }, { box: scan, y: 78 }], [{ box: risk, y: 207 }, { box: cat, y: 78 }]] as const) before.add(route(f, t, boxes, new Taken())!.pts);
  const r = route({ box: evs, y: 460 }, { box: risk, y: 78 }, boxes, taken)!;
  let n = 0;
  for (let i = 1; i < r.pts.length; i++) n += before.crossings(r.pts[i - 1]!, r.pts[i]!);
  expect(n).toBe(0);
});
