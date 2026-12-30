// Flow: a Mermaid flowchart block as SVG. Ported from the prototype's renderFlow.
// The prototype placed nodes by hand (col/row); here the columns come from the
// longest path from a start node, ignoring edges that loop back, and the rows from
// the order nodes appear in. On a phone the same graph runs top to bottom. A flow with
// many branches and loops, or whose lines or labels would run into each other that way,
// is laid out by ui/layout-flow.ts instead.

import type { FlowBlock, FlowNode } from '../../src/model.ts';
import { msg, T } from '../i18n.ts';
import { clashes, type DrawnEdge, isTangled, treeFlow } from '../layout-flow.ts';
import { attrs, fullLabel, reg, stateOf, type RC } from '../state.ts';
import { esc, tw } from '../util.ts';

interface Pos {
  cx: number;
  cy: number;
  w: number;
  col: number;
  row: number;
}

/** Column (rank) and row of every node; `back` holds the ids of edges that loop back. */
export function layoutFlow(b: FlowBlock): { col: Map<string, number>; row: Map<string, number>; back: Set<string> } {
  const out = new Map<string, string[]>();
  for (const e of b.edges) out.set(e.from, [...(out.get(e.from) ?? []), e.id]);
  const byId = new Map(b.edges.map(e => [e.id, e]));
  const back = new Set<string>();
  const state = new Map<string, 'open' | 'done'>();
  const visit = (n: string) => {
    state.set(n, 'open');
    for (const id of out.get(n) ?? []) {
      const to = byId.get(id)!.to;
      const s = state.get(to);
      if (s === 'open') back.add(id);
      else if (!s) visit(to);
    }
    state.set(n, 'done');
  };
  const incoming = new Set(b.edges.map(e => e.to));
  for (const n of b.nodes) if (!incoming.has(n.id) && !state.has(n.id)) visit(n.id);
  for (const n of b.nodes) if (!state.has(n.id)) visit(n.id);

  const col = new Map<string, number>(b.nodes.map(n => [n.id, 0]));
  const fwd = b.edges.filter(e => !back.has(e.id) && e.from !== e.to);
  for (let pass = 0; pass < b.nodes.length; pass++) {
    let changed = false;
    for (const e of fwd) {
      const c = (col.get(e.from) ?? 0) + 1;
      if (c > (col.get(e.to) ?? 0)) {
        col.set(e.to, c);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const row = new Map<string, number>();
  const used = new Map<number, number>();
  for (const n of b.nodes) {
    const c = col.get(n.id)!;
    row.set(n.id, used.get(c) ?? 0);
    used.set(c, (used.get(c) ?? 0) + 1);
  }
  return { col, row, back };
}

/** A step: its shape, its label in one or more lines, the API it calls and what is inconsistent about it. */
function nodeSVG(rc: RC, t: string, n: FlowNode, x: number, y: number, w: number, h: number, lines: string[]): string {
  const cx = x + w / 2;
  const rx = n.shape === 'start' || n.shape === 'end' ? Math.min(h / 2, 26) : 12;
  const bad = rc.issues.get(t)?.[0];
  const first = y + (h - (n.api ? 16 : 0) - lines.length * 18) / 2 + 14;
  let s = `<g ${attrs(rc, t, 'node')}><title>${esc(fullLabel(t))}${n.api ? `\napi: ${esc(n.api)}` : ''}</title>`;
  s += `<rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`;
  if (n.shape === 'end') s += `<rect class="shape2" x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" rx="${rx - 4}"/>`;
  lines.forEach((l, i) => (s += `<text class="lbl strong" x="${cx}" y="${first + i * 18}" text-anchor="middle">${esc(l)}</text>`));
  if (n.api) s += `<text class="api-ann" x="${cx}" y="${first + lines.length * 18 - 2}" text-anchor="middle">${esc(n.api)}</text>`;
  if (bad) s += `<circle class="bad-dot" cx="${x + w - 4}" cy="${y + 4}" r="5"/><text class="bad-txt" x="${cx}" y="${y + h + 13}" text-anchor="middle">${esc(msg(bad.message))}</text>`;
  return `${s}</g>`;
}

function renderTree(rc: RC, b: FlowBlock): string {
  const t = (id: string) => `flow:${b.id}#${id}`;
  const { w, h, nodes, edges } = treeFlow(b, rc.narrow);
  const lab = new Map(b.nodes.map(n => [n.id, n.label]));
  const lines = edges
    .map(({ edge: e, d, hit, label, ref }) => {
      const eid = t(e.id);
      reg(eid, 'flow', `${lab.get(e.from)} → ${lab.get(e.to)}`);
      let s = `<g ${attrs(rc, eid, 'edge')}><title>${esc(fullLabel(eid))}</title><path class="hitp" d="${hit}"/><path class="ln${e.dashed ? ' back' : ''}" d="${d}" marker-end="url(#ah-${stateOf(rc, eid) || 'n'})"/>`;
      label?.lines.forEach((l, i) => (s += `<text class="lbl edge-lbl" x="${label.x}" y="${label.y + i * 16}">${esc(l)}</text>`));
      if (ref) {
        const to = nodes.get(ref.to)!;
        const arrow = e.from === e.to ? '↻' : to.y < ref.y ? '↑' : '↓';
        s += `<g class="ref" data-jump="${esc(t(ref.to))}"><title>${esc(T(`Go to: ${lab.get(ref.to)}`, `跳到：${lab.get(ref.to)}`))}</title><rect class="refbox" x="${ref.x}" y="${ref.y}" width="${ref.w}" height="${ref.h}" rx="${ref.h / 2}"/><text class="lbl edge-lbl" x="${ref.x + 12}" y="${ref.y + 18.5}">${arrow} ${esc(ref.lines[0]!)}</text></g>`;
      }
      return `${s}</g>`;
    })
    .join('');
  const steps = b.nodes
    .map(n => {
      reg(t(n.id), 'flow', n.label);
      const p = nodes.get(n.id)!;
      return nodeSVG(rc, t(n.id), n, p.x, p.y, p.w, p.h, p.lines);
    })
    .join('');
  return `<svg class="diagram" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-w="${w}" data-h="${h}" role="img" aria-label="${esc(T('User flow', '使用者流程圖'))}">${lines}${steps}</svg>`;
}

export function renderFlowBlock(rc: RC, b: FlowBlock): string {
  if (isTangled(b)) return renderTree(rc, b);
  const V = rc.narrow;
  const COLW = 200;
  const NW = 132;
  const NH = 52;
  const X0 = 26;
  const Y0 = V ? 24 : 44;
  const ROWH = 128;
  const VROWW = 236;
  const VCOLH = 112;
  const t = (id: string) => `flow:${b.id}#${id}`;
  const { col, row, back } = layoutFlow(b);
  const pos: Record<string, Pos> = {};
  const lab: Record<string, string> = {};
  const widthOf = (n: FlowNode) => Math.max(NW, Math.ceil(tw(n.label, 13.5) + 40), n.api ? Math.ceil(tw(n.api, 11, true) + 28) : 0);
  // Columns as wide as their widest node, so a long label never runs into the next column.
  const colW = new Map<number, number>();
  for (const n of b.nodes) colW.set(col.get(n.id)!, Math.max(colW.get(col.get(n.id)!) ?? NW, widthOf(n)));
  const colX = new Map<number, number>();
  let acc = X0;
  for (const c of [...colW.keys()].sort((a, z) => a - z)) {
    colX.set(c, acc);
    acc += colW.get(c)! + (COLW - NW);
  }
  for (const n of b.nodes) {
    const w = widthOf(n);
    const c = col.get(n.id)!;
    const r = row.get(n.id)!;
    pos[n.id] = V
      ? { cx: X0 + r * VROWW + w / 2, cy: Y0 + NH / 2 + c * VCOLH, w, col: c, row: r }
      : { cx: colX.get(c)! + colW.get(c)! / 2, cy: Y0 + NH / 2 + r * ROWH, w, col: c, row: r };
    lab[n.id] = n.label;
  }
  const P = Object.values(pos);
  if (!P.length) return `<div class="empty-view">${esc(T('This flow has no steps yet.', '這個流程還沒有步驟。'))}</div>`;
  const W = Math.max(...P.map(p => p.cx + p.w / 2)) + X0 + (V ? 60 : 0);
  const H = Math.max(...P.map(p => p.cy)) + NH / 2 + 76;
  /** Another node sits on the straight line between a and b. */
  const blocked = (a: Pos, z: Pos) =>
    P.some(p => p !== a && p !== z && (a.cy === z.cy ? p.cy === a.cy && p.cx > Math.min(a.cx, z.cx) && p.cx < Math.max(a.cx, z.cx) : p.cx === a.cx && p.cy > Math.min(a.cy, z.cy) && p.cy < Math.max(a.cy, z.cy)));

  const drawn: DrawnEdge[] = [];
  const edges = b.edges
    .map(e => {
      const eid = t(e.id);
      reg(eid, 'flow', `${lab[e.from] ?? e.from} → ${lab[e.to] ?? e.to}`);
      const a = pos[e.from];
      const z = pos[e.to];
      if (!a || !z) return '';
      const st = stateOf(rc, eid) || 'n';
      let d: string;
      let lx: number;
      let ly: number;
      let anchor = 'middle';
      if (a === z) {
        const x = a.cx + a.w / 2;
        d = `M${x} ${a.cy - 10}C${x + 40} ${a.cy - 40} ${x + 40} ${a.cy + 40} ${x + 3} ${a.cy + 12}`;
        lx = x + 34;
        ly = a.cy + 4;
        anchor = 'start';
      } else if (a.cy === z.cy && !blocked(a, z)) {
        const dir = z.cx > a.cx ? 1 : -1;
        const x1 = a.cx + (dir * a.w) / 2;
        const x2 = z.cx - (dir * z.w) / 2;
        d = `M${x1 + dir} ${a.cy}L${x2 - dir * 3} ${z.cy}`;
        lx = (x1 + x2) / 2;
        ly = a.cy - 9;
      } else if (a.cx === z.cx && !blocked(a, z)) {
        const dir = z.cy > a.cy ? 1 : -1;
        const y1 = a.cy + (dir * NH) / 2;
        const y2 = z.cy - (dir * NH) / 2;
        d = `M${a.cx} ${y1 + dir}L${z.cx} ${y2 - dir * 3}`;
        lx = a.cx + 10;
        ly = (y1 + y2) / 2 + 4;
        anchor = 'start';
      } else if (a.cy === z.cy) {
        // same row with steps in between: arc under them
        const y1 = a.cy + NH / 2;
        const dip = y1 + 46;
        d = `M${a.cx} ${y1 + 1}C${a.cx} ${dip} ${z.cx} ${dip} ${z.cx} ${y1 + 3}`;
        lx = (a.cx + z.cx) / 2;
        ly = dip - 4;
      } else if (a.cx === z.cx) {
        // same column with steps in between: arc to the right of them
        const x1 = a.cx + a.w / 2;
        const out = x1 + 46;
        d = `M${x1 + 1} ${a.cy}C${out} ${a.cy} ${out} ${z.cy} ${z.cx + z.w / 2 + 3} ${z.cy}`;
        lx = out - 2;
        ly = (a.cy + z.cy) / 2 + 4;
        anchor = 'start';
      } else if (V) {
        const up = z.cy < a.cy ? -1 : 1;
        const x1 = a.cx;
        const y1 = a.cy + (up * NH) / 2;
        const hd = z.cx < a.cx ? -1 : 1;
        const tx = z.cx - (hd * z.w) / 2;
        d = `M${x1} ${y1 + up}L${x1} ${z.cy - up * 16}Q${x1} ${z.cy} ${x1 + hd * 16} ${z.cy}L${tx - hd * 3} ${z.cy}`;
        lx = x1 + 8;
        ly = (y1 + z.cy) / 2 + 4;
        anchor = 'start';
      } else if (z.cx > a.cx) {
        // forward to another row: out of the right side, down or up, into the left side
        const x1 = a.cx + a.w / 2;
        const x2 = z.cx - z.w / 2;
        const mx = (x1 + x2) / 2;
        const dy = z.cy > a.cy ? 1 : -1;
        d = `M${x1 + 1} ${a.cy}L${mx - 16} ${a.cy}Q${mx} ${a.cy} ${mx} ${a.cy + dy * 16}L${mx} ${z.cy - dy * 16}Q${mx} ${z.cy} ${mx + 16} ${z.cy}L${x2 - 3} ${z.cy}`;
        lx = mx + 8;
        ly = (a.cy + z.cy) / 2 + 4;
        anchor = 'start';
      } else {
        // back to an earlier column: out of the left side, then up or down into the node
        const up = z.cy < a.cy ? -1 : 1;
        const x1 = a.cx - a.w / 2;
        const y1 = a.cy;
        const tx = z.cx;
        const ty = z.cy - (up * NH) / 2;
        d = `M${x1 - 1} ${y1}L${tx + 16} ${y1}Q${tx} ${y1} ${tx} ${y1 + up * 16}L${tx} ${ty - up * 3}`;
        lx = (x1 + tx) / 2;
        ly = y1 - 9;
      }
      const lw = tw(e.label ?? '', 12.5);
      drawn.push({ from: e.from, to: e.to, d, label: e.label ? { x: anchor === 'middle' ? lx - lw / 2 : lx, y: ly - 11, w: lw, h: 14 } : null });
      const dashed = e.dashed || back.has(e.id);
      return `<g ${attrs(rc, eid, 'edge')}><title>${esc(fullLabel(eid))}</title><path class="hitp" d="${d}"/><path class="ln${dashed ? ' back' : ''}" d="${d}" marker-end="url(#ah-${st})"/>${
        e.label ? `<text class="lbl edge-lbl" x="${lx}" y="${ly}" text-anchor="${anchor}">${esc(e.label)}</text>` : ''
      }</g>`;
    })
    .join('');
  if (clashes(new Map(b.nodes.map(n => [n.id, { x: pos[n.id]!.cx - pos[n.id]!.w / 2, y: pos[n.id]!.cy - NH / 2, w: pos[n.id]!.w, h: NH }])), drawn)) return renderTree(rc, b);

  const nodes = b.nodes
    .map(n => {
      const eid = t(n.id);
      reg(eid, 'flow', n.label);
      const p = pos[n.id]!;
      const x = p.cx - p.w / 2;
      const y = p.cy - NH / 2;
      const rx = n.shape === 'start' || n.shape === 'end' ? NH / 2 : 12;
      const bad = rc.issues.get(eid)?.[0];
      let s = `<g ${attrs(rc, eid, 'node')}><title>${esc(fullLabel(eid))}${n.api ? `\napi: ${esc(n.api)}` : ''}</title>`;
      s += `<rect class="shape" x="${x}" y="${y}" width="${p.w}" height="${NH}" rx="${rx}"/>`;
      if (n.shape === 'end') s += `<rect class="shape2" x="${x + 4}" y="${y + 4}" width="${p.w - 8}" height="${NH - 8}" rx="${rx - 4}"/>`;
      if (n.api) {
        s += `<text class="lbl strong" x="${p.cx}" y="${p.cy - 2}" text-anchor="middle">${esc(n.label)}</text>`;
        s += `<text class="api-ann" x="${p.cx}" y="${p.cy + 14}" text-anchor="middle">${esc(n.api)}</text>`;
      } else s += `<text class="lbl strong" x="${p.cx}" y="${p.cy + 5}" text-anchor="middle">${esc(n.label)}</text>`;
      if (bad) s += `<circle class="bad-dot" cx="${x + p.w - 4}" cy="${y + 4}" r="5"/><text class="bad-txt" x="${p.cx}" y="${y + NH + 18}" text-anchor="middle">${esc(msg(bad.message))}</text>`;
      return `${s}</g>`;
    })
    .join('');
  return `<svg class="diagram" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-w="${W}" data-h="${H}" role="img" aria-label="${esc(T('User flow', '使用者流程圖'))}">${edges}${nodes}</svg>`;
}
