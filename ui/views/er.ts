// ER: a DBML block as SVG, tables placed by layout-er.ts. Ported from the
// prototype's renderER; tables, fields and relations are keyed by target strings.

import type { ErdBlock } from '../../src/model.ts';
import { HDR, ROW, tableBoxes } from '../layout-er.ts';
import { labelAt, pathD, route, Taken } from '../er-route.ts';
import { msg, T } from '../i18n.ts';
import { attrs, fullLabel, reg, type RC } from '../state.ts';
import { esc, tw } from '../util.ts';

export function renderErBlock(rc: RC, b: ErdBlock): string {
  const t = (id: string) => `erd:${b.id}#${id}`;
  const boxes = tableBoxes(b, rc.data.layout, rc.narrow);
  const rows: Record<string, Record<string, number>> = {};
  let maxX = 0;
  let maxY = 0;
  const tables = b.tables
    .map(tb => {
      const box = boxes.get(tb.id)!;
      const teid = t(tb.id);
      reg(teid, 'er', tb.id);
      rows[tb.id] = {};
      maxX = Math.max(maxX, box.x + box.w);
      maxY = Math.max(maxY, box.y + box.h);
      const { x, y, w, h } = box;
      let s = `<g ${attrs(rc, teid, 'table')} data-x="${x}" data-y="${y}"><title>${esc(fullLabel(teid))}</title>`;
      s += `<rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/>`;
      s += `<path class="thead" d="M${x + 1} ${y + 12}a11 11 0 0 1 11 -11h${w - 24}a11 11 0 0 1 11 11v${HDR - 12}h-${w - 2}z"/>`;
      s += `<text class="lbl strong tname" x="${x + 16}" y="${y + 26}">${esc(tb.id)}</text>`;
      s += `<text class="tmeta" x="${x + w - 14}" y="${y + 26}" text-anchor="end">${esc(T(`${tb.fields.length} fields`, `${tb.fields.length} 欄`))}</text>`;
      tb.fields.forEach((f, i) => {
        const feid = t(`${tb.id}.${f.name}`);
        reg(feid, 'er', `${tb.id}.${f.name}`);
        const ry = y + HDR + i * ROW;
        rows[tb.id]![f.name] = ry + ROW / 2;
        const bad = rc.issues.get(feid)?.[0];
        s += `<g ${attrs(rc, feid, 'field')}><title>${esc(`${tb.id}.${f.name}`)} ${esc(f.enumValues ? `${f.type}: enum(${f.enumValues.join(', ')})` : f.type)}${f.fk ? ` → ${esc(f.fk)}` : ''}${f.default !== undefined ? ` = ${esc(f.default)}` : ''}${bad ? `\n${esc(msg(bad.message))}` : ''}</title>`;
        s += `<rect class="frow" x="${x + 1}" y="${ry + 1}" width="${w - 2}" height="${ROW - 2}" rx="6"/>`;
        if (f.pk || f.fk) s += `<text class="key" x="${x + 14}" y="${ry + 19}">${f.pk ? 'PK' : 'FK'}</text>`;
        s += `<text class="fname" x="${x + 40}" y="${ry + 19}">${esc(f.name)}</text>`;
        s += `<text class="ftype" x="${x + w - 14}" y="${ry + 19}" text-anchor="end">${esc(f.type)}</text></g>`;
      });
      return `${s}</g>`;
    })
    .join('');

  const end = (ref: string) => {
    const dot = ref.indexOf('.');
    const table = ref.slice(0, dot);
    const field = ref.slice(dot + 1).split(',')[0]!.trim();
    return { table, field, box: boxes.get(table), y: rows[table]?.[field] };
  };
  const all = [...boxes.values()];
  const taken = new Taken();
  const rels = b.rels
    .map(r => {
      const eid = t(r.id);
      reg(eid, 'er', `${r.from} → ${r.to}`);
      const A = end(r.from);
      const B = end(r.to);
      const a = A.box;
      const z = B.box;
      if (!a || !z || A.y === undefined || B.y === undefined) return '';
      const y1 = A.y;
      const y2 = B.y;
      const bad = rc.issues.get(eid)?.[0];
      const title = `<title>${esc(fullLabel(eid))}${bad ? `\n${esc(msg(bad.message))}` : ''}</title>`;
      const label = `${esc(A.field)} → ${esc(B.field)}`;
      const tail = bad ? (x: number, y: number) => `<text class="bad-txt" x="${x}" y="${y + 22}" text-anchor="middle">${esc(msg(bad.message))}</text>` : () => '';
      // Through the space between tables, so a line never crosses one.
      const way = route({ box: a, y: y1 }, { box: z, y: y2 }, all, taken);
      if (way) {
        const d = pathD(way.pts);
        const p0 = way.pts[0]!;
        const pn = way.pts[way.pts.length - 1]!;
        for (const p of way.pts) {
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
        const at = labelAt(way.pts, tw(`${A.field} → ${B.field}`, 11.5, true) + 16);
        const lbl = at.level
          ? `<text class="lbl rel-lbl" x="${at.x}" y="${at.y - 8}" text-anchor="middle">${label}</text>`
          : `<text class="lbl rel-lbl" x="${at.x - 7}" y="${at.y}" text-anchor="middle" transform="rotate(-90 ${at.x - 7} ${at.y})">${label}</text>`;
        return `<g ${attrs(rc, eid, 'rel')}>${title}<path class="hitp" d="${d}"/><path class="ln" d="${d}"/><circle cx="${pn.x + way.to * 4}" cy="${pn.y}" r="3.5" class="end-dot"/><text class="card-n" x="${p0.x + (way.from === 1 ? 6 : -14)}" y="${p0.y - 7}">N</text><text class="card-n" x="${pn.x + (way.to === 1 ? 8 : -14)}" y="${pn.y - 7}">1</text>${lbl}${tail(at.x, at.y)}</g>`;
      }
      const overlap = a.x < z.x + z.w && z.x < a.x + a.w;
      if (overlap) {
        const x1 = a.x;
        const x2 = z.x;
        const bx = Math.min(x1, x2) - 50;
        const my = (y1 + y2) / 2;
        const d = `M${x1} ${y1}C${bx} ${y1} ${bx} ${y2} ${x2} ${y2}`;
        return `<g ${attrs(rc, eid, 'rel')}>${title}<path class="hitp" d="${d}"/><path class="ln" d="${d}"/><circle cx="${x2 - 4}" cy="${y2}" r="3.5" class="end-dot"/><text class="card-n" x="${x1 - 14}" y="${y1 - 7}">N</text><text class="card-n" x="${x2 - 14}" y="${y2 - 7}">1</text><text class="lbl rel-lbl" x="${bx + 33}" y="${my}" text-anchor="middle" transform="rotate(-90 ${bx + 33} ${my})">${label}</text></g>`;
      }
      const leftToRight = a.x > z.x;
      const x1 = leftToRight ? a.x : a.x + a.w;
      const x2 = leftToRight ? z.x + z.w : z.x;
      const mx = (x1 + x2) / 2;
      const d = `M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
      return `<g ${attrs(rc, eid, 'rel')}>${title}<path class="hitp" d="${d}"/><path class="ln" d="${d}"/><circle cx="${x2 + (leftToRight ? 4 : -4)}" cy="${y2}" r="3.5" class="end-dot"/><text class="card-n" x="${x1 + (leftToRight ? -14 : 8)}" y="${y1 - 7}">N</text><text class="card-n" x="${x2 + (leftToRight ? 8 : -14)}" y="${y2 - 7}">1</text><text class="lbl rel-lbl" x="${mx}" y="${Math.min(y1, y2) - 12}" text-anchor="middle">${label}</text>${
        bad ? `<text class="bad-txt" x="${mx}" y="${Math.max(y1, y2) + 22}" text-anchor="middle">${esc(msg(bad.message))}</text>` : ''
      }</g>`;
    })
    .join('');
  const W = maxX + (rc.narrow ? 20 : 40);
  const H = maxY + (rc.narrow ? 20 : 40);
  return `<svg class="diagram" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-w="${W}" data-h="${H}" role="img" aria-label="${esc(T('ER diagram', 'ER 圖'))}">${tables}${rels}</svg>`;
}
