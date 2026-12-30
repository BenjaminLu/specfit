// The layout of a flow with many branches and loops (ui/layout-flow.ts).
import { describe, expect, test } from 'bun:test';
import type { FlowBlock } from '../src/model.ts';
import { parseFlow } from '../src/parse/mermaid-flow.ts';
import { type Box, clashes, isTangled, treeFlow, wrapText } from '../ui/layout-flow.ts';

const flow = (lines: string) => ({ ...parseFlow(`flowchart LR\n${lines}`), kind: 'flow', id: 'f', raw: lines }) as unknown as FlowBlock;
const TANGLED = flow(`open([Open the link]) --> state{{State?}}
  state -->|UNUSED| pick[Pick an address]
  state -->|PROCESSING| check
  state -->|FAILED| failed
  state -->|USED| used([Used])
  pick -->|under the limit| send[Send]
  pick -->|at the limit| full[A warning]
  full -->|another address| pick
  full -->|go on| send
  send --> reply{{Reply?}}
  reply -->|PROCESSING| check[Check]
  reply -->|FAILED：SENDING_TO_ANOTHER_ADDRESS| taken([Taken])
  check --> result{{Result?}}
  result -->|PROCESSING| check
  result -->|FAILED| failed[Why it failed]
  result -->|ACTIVE| done([Done])
  failed -->|again| pick
  done --> done`);

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** The straight pieces of a path, its rounded corners as their two ends. */
function pieces(d: string): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  let x = 0;
  let y = 0;
  for (const [, c, rest] of d.matchAll(/([MHVQ])([^MHVQ]*)/g)) {
    const n = rest!.trim().split(/\s+/).map(Number);
    const [nx, ny] = c === 'H' ? [n[0]!, y] : c === 'V' ? [x, n[0]!] : [n.at(-2)!, n.at(-1)!];
    if (c !== 'M') out.push([Math.min(x, nx), Math.min(y, ny), Math.max(x, nx), Math.max(y, ny)]);
    [x, y] = [nx, ny];
  }
  return out;
}

for (const narrow of [false, true]) {
  describe(narrow ? 'on a phone' : 'on a screen', () => {
    const t = treeFlow(TANGLED, narrow);
    const boxes = [...t.nodes.values(), ...t.edges.flatMap(e => (e.ref ? [e.ref] : []))];

    test('every step and every edge is drawn once, inside the picture', () => {
      expect([...t.nodes.keys()].sort()).toEqual(TANGLED.nodes.map(n => n.id).sort());
      expect(t.edges.map(e => e.edge.id).sort()).toEqual(TANGLED.edges.map(e => e.id).sort());
      for (const b of boxes) expect(b.x >= 0 && b.y >= 0 && b.x + b.w <= t.w && b.y + b.h <= t.h).toBe(true);
    });
    test('nothing lies on anything else', () => {
      boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => expect(overlap(a, b)).toBe(false)));
    });
    test('no line runs through a step, and lines of different steps do not cross', () => {
      const lines = t.edges.flatMap(e => pieces(e.hit).map(p => ({ from: e.edge.from, p })));
      for (const { p: [x1, y1, x2, y2] } of lines) for (const b of boxes) expect(x1 < b.x + b.w - 1 && x2 > b.x + 1 && y1 < b.y + b.h - 1 && y2 > b.y + 1).toBe(false);
      for (const a of lines) for (const b of lines) if (a.from !== b.from) expect(a.p[0] <= b.p[2] && b.p[0] <= a.p[2] && a.p[1] <= b.p[3] && b.p[1] <= a.p[3]).toBe(false);
    });
    test('an edge into a step drawn elsewhere ends in a reference to it', () => {
      const ref = (id: string) => t.edges.find(e => e.edge.id === id)!.ref?.to;
      expect(ref('e:full-pick')).toBe('pick');
      expect(ref('e:state-failed')).toBe('failed');
      expect(ref('e:done-done')).toBe('done');
      expect(ref('e:open-state')).toBeUndefined();
    });
  });
}

test('only a flow with many extra edges is laid out this way', () => {
  expect(isTangled(TANGLED)).toBe(true);
  expect(isTangled(flow('a --> b\n  b --> c\n  c --> a'))).toBe(false);
});

describe('a drawing in columns clashes', () => {
  const nodes = new Map(['a', 'b', 'c', 'd'].map((id, i) => [id, { x: (i % 2) * 200, y: i < 2 ? 0 : 100, w: 80, h: 40 }]));
  const edge = (from: string, to: string, d: string, label: { x: number; y: number; w: number; h: number } | null = null) => ({ from, to, d, label });
  const top = edge('a', 'b', 'M81 20L197 20', { x: 120, y: 0, w: 30, h: 14 });
  test.each([
    ['lines apart', [top, edge('c', 'd', 'M81 120L197 120')], false],
    ['lines out of one step that share their way', [top, edge('a', 'd', 'M81 20L124 20Q140 20 140 36L140 104Q140 120 156 120L197 120')], false],
    ['two lines that cross', [edge('a', 'd', 'M81 20L197 120'), edge('c', 'b', 'M81 120L197 20')], true],
    ['a line through a step', [edge('a', 'd', 'M40 20L40 120L197 120')], true],
    ['a label on another line', [top, edge('a', 'd', 'M81 20L197 120', { x: 100, y: 13, w: 30, h: 14 })], true],
    ['a label on another label', [top, edge('c', 'd', 'M81 120L197 120', { x: 130, y: 4, w: 30, h: 12 })], true],
    ['a label on a step', [edge('a', 'b', 'M81 20L197 20', { x: 60, y: 0, w: 60, h: 14 })], true],
  ])('%s: %#', (_what, edges, is) => expect(clashes(nodes, edges)).toBe(is));

  test('a long flow is looked at quickly', () => {
    const many = new Map(Array.from({ length: 1000 }, (_, i) => [`n${i}`, { x: i * 200, y: 0, w: 132, h: 52 }] as const));
    const edges = Array.from({ length: 999 }, (_, i) => edge(`n${i}`, `n${i + 1}`, `M${i * 200 + 133} 26L${i * 200 + 197} 26`));
    const t0 = performance.now();
    expect(clashes(many, edges)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

test('a long label breaks into lines of about the same length, with words and codes whole', () => {
  expect(wrapText('用映射碼和目前錢包的地址查碼', 176, 13.5)).toEqual(['用映射碼和目前', '錢包的地址查碼']);
  expect(wrapText('FAILED：RATE_LIMITED', 130, 12.5)).toEqual(['FAILED：', 'RATE_LIMITED']);
  expect(wrapText('', 100, 12)).toEqual([]);
});
