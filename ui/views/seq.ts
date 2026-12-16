// Sequence: a Mermaid sequenceDiagram block as SVG. Ported from the prototype's
// renderSeq; actors, messages and alt frames are keyed by their target strings.

import type { SeqBlock, SeqItem } from '../../src/model.ts';
import { msg, T } from '../i18n.ts';
import { attrs, fullLabel, reg, stateOf, type RC } from '../state.ts';
import { esc, tw } from '../util.ts';

export function renderSeqBlock(rc: RC, b: SeqBlock): string {
  const N = rc.narrow;
  const GAP = N ? 150 : 200;
  const X0 = N ? 70 : 100;
  const HW = N ? 60 : 66;
  const t = (id: string) => `sequence:${b.id}#${id}`;
  const AX: Record<string, number> = {};
  const AL: Record<string, string> = {};
  b.actors.forEach((a, i) => {
    AX[a.id] = X0 + i * GAP;
    AL[a.id] = a.label;
  });
  const W = X0 * 2 + Math.max(0, b.actors.length - 1) * GAP;
  let y = 116;
  const out: string[] = [];
  const frames: string[] = [];

  const walk = (it: SeqItem) => (it.type === 'alt' ? alt(it) : message(it));

  function message(it: Extract<SeqItem, { type: 'msg' }>) {
    const eid = t(it.id);
    const x1 = AX[it.from] ?? X0;
    const x2 = AX[it.to] ?? X0;
    if (it.id) reg(eid, 'seq', `${AL[it.from] ?? it.from} → ${AL[it.to] ?? it.to}: ${it.label}`);
    const bad = it.id ? rc.issues.get(eid)?.[0] : undefined;
    const st = (it.id && stateOf(rc, eid)) || 'n';
    const lines: [string, string][] = [];
    if (it.note) lines.push(['sub', it.note]);
    if (bad) lines.push(['bad', msg(bad.message)]);
    const extra = lines.length * 17;
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    const lx = x1 === x2 ? x1 + 40 : (x1 + x2) / 2;
    const dir = x2 >= x1 ? 1 : -1;
    const mono = !!it.api || /^\d{3}\b/.test(it.label);
    const tag = it.id ? attrs(rc, eid, 'msg') : 'class="el msg"';
    let s = `<g ${tag}><title>${esc(it.id ? fullLabel(eid) : it.label)}</title>`;
    s += `<rect class="hit" x="${lo - 10}" y="${y - 27}" width="${hi - lo + 20}" height="${35 + extra}" rx="9"/>`;
    if (x1 === x2) {
      // a message to itself: a small loop on the right of the lifeline
      s += `<path class="ln${it.ret ? ' ret' : ''}" d="M${x1 + 2} ${y - 8}h34v16h-31" fill="none" marker-end="url(#ah-${st})"/>`;
    } else {
      s += `<line class="ln${it.ret ? ' ret' : ''}" x1="${x1 + dir * 2}" y1="${y}" x2="${x2 - dir * 3}" y2="${y}" marker-end="url(#ah-${st})"/>`;
    }
    s += `<text class="lbl${mono ? ' mono' : ''}" x="${lx}" y="${y - 9}" text-anchor="middle">${esc(it.label)}</text>`;
    if (bad) s += `<circle class="bad-dot" cx="${lx + tw(it.label, N ? (mono ? 14.5 : 16) : mono ? 12.5 : 13.5, mono) / 2 + 11}" cy="${y - 13}" r="5"/>`;
    lines.forEach((l, k) => {
      s += `<text class="${l[0]}-txt" x="${lx}" y="${y + 18 + k * 17}" text-anchor="middle">${esc(l[1])}</text>`;
    });
    s += '</g>';
    out.push(s);
    y += 46 + extra;
  }

  function actorsIn(items: SeqItem[], set: Set<number>): Set<number> {
    for (const it of items) {
      if (it.type === 'alt') it.branches.forEach(br => actorsIn(br.items, set));
      else {
        set.add(AX[it.from] ?? X0);
        set.add(AX[it.to] ?? X0);
      }
    }
    return set;
  }

  function alt(it: Extract<SeqItem, { type: 'alt' }>) {
    const eid = t(it.id);
    const cond0 = it.branches[0]?.cond ?? '';
    if (it.id) reg(eid, 'seq', `alt [${cond0}]`);
    const xs = [...actorsIn([it], new Set())];
    const fx = Math.max(8, (xs.length ? Math.min(...xs) : X0) - 80);
    const fx2 = Math.min(W - 8, (xs.length ? Math.max(...xs) : X0) + 80);
    const top = y - 34;
    y += 24;
    const seps: { y: number; cond: string }[] = [];
    it.branches.forEach((br, bi) => {
      if (bi > 0) {
        seps.push({ y: y - 30, cond: br.cond });
        y += 22;
      }
      br.items.forEach(walk);
    });
    const bottom = y - 28;
    y += 16;
    let s = `<g ${it.id ? attrs(rc, eid, 'frame') : 'class="el frame"'}><title>${esc(it.id ? fullLabel(eid) : `alt [${cond0}]`)}</title>`;
    s += `<rect class="fr" x="${fx}" y="${top}" width="${fx2 - fx}" height="${bottom - top}" rx="10"/>`;
    s += `<path class="fr-tab" d="M${fx} ${top + 10}a10 10 0 0 1 10 -10h34v14l-8 8h-36z"/>`;
    s += `<text class="fr-k" x="${fx + 12}" y="${top + 15}">alt</text><text class="fr-c" x="${fx + 58}" y="${top + 15}">[${esc(cond0)}]</text>`;
    for (const p of seps) s += `<line class="fr-sep" x1="${fx}" y1="${p.y}" x2="${fx2}" y2="${p.y}"/><text class="fr-c" x="${fx + 12}" y="${p.y + 16}">[${esc(p.cond)}]</text>`;
    s += '</g>';
    frames.push(s);
  }

  b.items.forEach(walk);
  const H = y + 4;
  const lifes = b.actors.map(a => `<line class="life" x1="${AX[a.id]}" y1="64" x2="${AX[a.id]}" y2="${H - 6}"/>`).join('');
  const acts = b.actors
    .map(a => {
      const eid = t(a.id);
      reg(eid, 'seq', a.label);
      const x = AX[a.id]!;
      return `<g ${attrs(rc, eid, 'actor')}><title>${esc(fullLabel(eid))}</title><rect class="shape" x="${x - HW}" y="24" width="${HW * 2}" height="40" rx="12"/><text class="lbl strong" x="${x}" y="49" text-anchor="middle">${esc(a.label)}</text></g>`;
    })
    .join('');
  return `<svg class="diagram${N ? ' nw' : ''}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-w="${W}" data-h="${H}" role="img" aria-label="${esc(T('Sequence diagram', 'Sequence 圖'))}">${lifes}${frames.join('')}${out.join('')}${acts}</svg>`;
}
