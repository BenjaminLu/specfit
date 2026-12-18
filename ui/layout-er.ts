// Where ER tables sit. The default is an automatic grid; a table the captain dragged
// keeps its place, saved in the design's .layout.json through PUT api/layout and
// never in design.md. On a phone the tables stack so the diagram stays legible.

import type { ErdBlock, ErdTable } from '../src/model.ts';
import type { ErLayout } from '../src/design-app.ts';
import { api, S, UI } from './state.ts';
import { $, toast, tw } from './util.ts';
import { Tf } from './i18n.ts';

export const HDR = 40;
export const ROW = 30;
const GAP_X = 170;
const GAP_Y = 70;
const MARGIN = 40;

export function tableWidth(t: ErdTable): number {
  // A named enum shows its name; its values are in the row's tooltip, so one long enum does not widen the table.
  const fields = t.fields.map(f => 40 + tw(f.name, 12.5, true) + 24 + tw(f.type, 11.5, true) + 14);
  return Math.ceil(Math.max(220, 16 + tw(t.id, 14, true) + 60 + 40, ...fields));
}

export const tableHeight = (t: ErdTable) => HDR + t.fields.length * ROW + 8;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Top-left corner and size of every table in the block. */
export function tableBoxes(b: ErdBlock, layout: ErLayout, narrow: boolean): Map<string, Box> {
  const out = new Map<string, Box>();
  if (narrow) {
    let y = 30;
    for (const t of b.tables) {
      const h = tableHeight(t);
      out.set(t.id, { x: 64, y, w: tableWidth(t), h });
      y += h + 54;
    }
    return out;
  }
  const n = b.tables.length;
  const cols = n <= 3 ? Math.max(n, 1) : Math.ceil(Math.sqrt(n));
  const colW: number[] = [];
  const rowH: number[] = [];
  b.tables.forEach((t, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    colW[c] = Math.max(colW[c] ?? 0, tableWidth(t));
    rowH[r] = Math.max(rowH[r] ?? 0, tableHeight(t));
  });
  const saved = layout[b.id] ?? {};
  b.tables.forEach((t, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = MARGIN + colW.slice(0, c).reduce((a, w) => a + w + GAP_X, 0);
    const y = MARGIN + rowH.slice(0, r).reduce((a, h) => a + h + GAP_Y, 0);
    const p = saved[t.id];
    out.set(t.id, { x: p ? Math.max(0, p.x) : x, y: p ? Math.max(0, p.y) : y, w: tableWidth(t), h: tableHeight(t) });
  });
  return out;
}

/**
 * Drag a table to move it (not in comment mode, not while previewing, not on a
 * phone). `redraw` re-renders the ER pane from S.data.layout.
 */
export function enableTableDrag(redraw: () => void): void {
  let drag: { block: string; table: string; x0: number; y0: number; start: { x: number; y: number }; scale: number; moved: boolean } | null = null;
  const pane = () => $('.pane[data-view="er"]');

  pane().addEventListener('pointerdown', e => {
    if (e.button !== 0 || UI.commenting || S.preview || UI.narrow || !S.data) return;
    const g = (e.target as Element).closest('.el.table') as SVGGElement | null;
    const sec = g?.closest('[data-block]') as HTMLElement | null;
    if (!g || !sec || sec.querySelector('.block-error')) return;
    const block = sec.dataset.block!.slice('erd:'.length);
    const table = g.dataset.eid!.split('#')[1]!;
    const svg = g.ownerSVGElement!;
    const scale = svg.getBoundingClientRect().width / Number(svg.dataset.w);
    const x = Number(g.dataset.x);
    const y = Number(g.dataset.y);
    drag = { block, table, x0: e.clientX, y0: e.clientY, start: { x, y }, scale, moved: false };
  });

  window.addEventListener('pointermove', e => {
    if (!drag || !S.data) return;
    const dx = (e.clientX - drag.x0) / drag.scale;
    const dy = (e.clientY - drag.y0) / drag.scale;
    if (!drag.moved && Math.hypot(dx, dy) * drag.scale < 5) return;
    drag.moved = true;
    pane().classList.add('dragging');
    const layout = (S.data.layout[drag.block] ??= {});
    layout[drag.table] = { x: Math.max(0, Math.round(drag.start.x + dx)), y: Math.max(0, Math.round(drag.start.y + dy)) };
    redraw();
  });

  window.addEventListener('pointerup', () => {
    const d = drag;
    drag = null;
    if (!d?.moved || !S.data) return;
    pane().classList.remove('dragging');
    // the click that ends a drag is not a selection
    const swallow = (ev: Event) => ev.stopPropagation();
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    // fill in the auto positions of the other tables, so the grid does not shift around the one that moved
    const b = S.data.doc.nodes.find((n): n is ErdBlock => 'kind' in n && n.kind === 'erd' && n.id === d.block);
    if (b) {
      const boxes = tableBoxes(b, S.data.layout, false);
      const all = (S.data.layout[d.block] ??= {});
      for (const [id, box] of boxes) all[id] ??= { x: box.x, y: box.y };
    }
    api('PUT', 'api/layout', S.data.layout).catch(err => toast(Tf('Could not save the layout: {m}', '版面沒有存起來：{m}', { m: err.message })));
  });
}
