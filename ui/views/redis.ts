// Redis: a `redis` block as three layers, writers → keys → readers. Each key is a box like an
// ER table (header, one row per field, a footer with its source); each write or read is an
// edge ending on the row of the field it touches, with the Redis command on the line. ELK
// (ui/vendor/elkjs, loaded only when a design has a redis block) places the boxes and routes
// the edges; the same block always gives the same picture. On a narrow pane the layers stack:
// each key with its writers above and its readers below.

import type { ApiOp, RedisBlock, RedisEdge, RedisKey } from '../../src/model.ts';
import { msg, T } from '../i18n.ts';
import { attrs, fullLabel, reg, type RC } from '../state.ts';
import { esc } from '../util.ts';

/** Each writer's and reader's colour, in the order they first appear. */
const PALETTE = ['#2f6fd6', '#c2410c', '#0f8a6a', '#7c3aed', '#a16207', '#0e7490', '#be185d', '#4d7c0f'];
const BAD = '#d92d20';
const HEAD = 34;
const ROW = 28;

interface Who {
  name: string;
  sub: string;
  cls: '' | 'job' | 'svc' | 'bad';
  color: string;
}

interface Drawn {
  block: RedisBlock;
  who: Map<string, Who>;
  /** `w:<name>` / `r:<name>` → the edges of that role, with the key they touch. */
  edges: { from: string; to: string; cmd: string; field: string; read: boolean; bad: boolean; color: string }[];
  keyIds: Map<string, RedisKey>;
}

const t = (b: RedisBlock, el: string) => `redis:${b.id}#${el}`;
const keyId = (i: number) => `k${i}`;

function model(rc: RC, b: RedisBlock): Drawn {
  const ops = new Map<string, ApiOp>();
  for (const n of rc.data.doc.nodes) if ('kind' in n && n.kind === 'openapi') for (const o of n.ops) if (o.id && !ops.has(o.id)) ops.set(o.id, o);
  const actors = new Map(b.actors.map(a => [a.name, a]));
  const who = new Map<string, Who>();
  let c = 0;
  const whoOf = (name: string) => {
    let w = who.get(name);
    if (w) return w;
    const op = ops.get(name);
    const actor = actors.get(name);
    if (op) w = { name, sub: `${op.method} ${op.path}`, cls: '', color: PALETTE[c++ % PALETTE.length]! };
    else if (actor) {
      const kind = actor.kind === 'service' ? T('service', '服務') : T('job', '排程');
      w = { name, sub: actor.note ? `${kind} · ${actor.note}` : kind, cls: actor.kind === 'service' ? 'svc' : 'job', color: PALETTE[c++ % PALETTE.length]! };
    } else w = { name, sub: T('not an operation in the API', 'API 裡沒有這個 operation'), cls: 'bad', color: BAD };
    who.set(name, w);
    return w;
  };
  const edges: Drawn['edges'] = [];
  const keyIds = new Map<string, RedisKey>();
  b.keys.forEach((k, i) => {
    keyIds.set(keyId(i), k);
    const one = (e: RedisEdge, read: boolean) => {
      const w = whoOf(e.by);
      const fieldOk = !e.field || k.fields.some(f => f.name === e.field);
      const role = `${read ? 'r' : 'w'}:${e.by}`;
      edges.push({ from: read ? keyId(i) : role, to: read ? role : keyId(i), cmd: e.cmd, field: fieldOk ? e.field : '', read, bad: w.cls === 'bad' || !fieldOk, color: fieldOk ? w.color : BAD });
    };
    k.writes.forEach(e => one(e, false));
    k.reads.forEach(e => one(e, true));
  });
  return { block: b, who, edges, keyIds };
}

function whoHTML(w: Who, id: string, extra = ''): string {
  return `<div class="op2 ${w.cls}${extra}" data-id="${esc(id)}" style="border-left-color:${w.color}">${esc(w.name)}<small>${esc(w.sub)}</small></div>`;
}

function keyHTML(rc: RC, b: RedisBlock, k: RedisKey, id: string): string {
  const keid = t(b, k.key);
  reg(keid, 'redis', k.key);
  const issues = rc.issues.get(keid) ?? [];
  let s = `<div ${attrs(rc, keid, `k2${issues.length ? ' iss' : ''}`)} data-id="${esc(id)}"><div class="k2h" title="${esc([fullLabel(keid), ...issues.map(i => msg(i.message))].join('\n'))}"><code>${esc(k.key)}</code><span class="ty">${esc(k.type.toUpperCase())}</span><span class="ttl">${esc(k.ttl || T('no expiry', '不過期'))}</span></div>`;
  for (const f of k.fields) {
    const feid = t(b, `${k.key}.${f.name}`);
    reg(feid, 'redis', `${k.key} · ${f.name}`);
    s += `<div ${attrs(rc, feid, 'k2r')} title="${esc(`${f.name} ${f.type}${f.meaning ? `: ${f.meaning}` : ''}${f.example ? ` (${f.example})` : ''}`)}"><b>${esc(f.name)}</b><i>${esc(f.type)}</i><span>${esc(f.meaning)}</span><em>${esc(f.example)}</em></div>`;
  }
  const src = k.source ? `${T('Source', '來源')} <code>${esc(k.source)}</code>` : esc(T('Not from a table', '不從資料表來'));
  s += `<div class="k2s" title="${esc([k.source ?? '', k.invalidate ?? ''].filter(Boolean).join(' · '))}">${src}${k.invalidate ? ` · ${esc(k.invalidate)}` : ''}</div>`;
  for (const i of issues) s += `<div class="k2w">${esc(msg(i.message))}</div>`;
  return `${s}</div>`;
}

function legend(): string {
  const line = (dash: string) => `<svg width="28" height="8" aria-hidden="true"><path d="M0 4h28" stroke="currentColor" stroke-width="1.3"${dash}/></svg>`;
  return `<div class="rlegend"><span>${line('')}${esc(T('Write', '寫入'))}</span><span>${line(' stroke-dasharray="4 3"')}${esc(T('Read', '讀取'))}</span><span>${esc(
    T('A line ends on the field it touches; the label is the Redis command', '線接到它動的那個欄位；框裡是 Redis 指令'),
  )}</span></div>`;
}

export function renderRedisBlock(rc: RC, b: RedisBlock): string {
  const m = model(rc, b);
  const head = `<div class="api-head"><div><div class="muted small">REDIS · redis id=${esc(b.id)} · ${esc(`${b.keys.length} ${b.keys.length === 1 ? 'KEY' : 'KEYS'}`)}</div><div class="api-title">Redis</div></div></div>`;
  if (!b.keys.length) return `<div class="api-doc rdoc">${head}<div class="empty-view">${esc(T('This block has no keys yet.', '這個區塊還沒有 key。'))}</div></div>`;
  if (rc.narrow) return `<div class="api-doc rdoc">${head}${legend()}${stacked(rc, b, m)}</div>`;
  let nodes = '';
  const roles = new Set(m.edges.flatMap(e => [e.from, e.to]).filter(x => x.startsWith('w:') || x.startsWith('r:')));
  for (const role of [...roles].filter(r => r.startsWith('w:'))) nodes += whoHTML(m.who.get(role.slice(2))!, role, ' nd');
  for (const role of [...roles].filter(r => r.startsWith('r:'))) nodes += whoHTML(m.who.get(role.slice(2))!, role, ' nd');
  b.keys.forEach((k, i) => (nodes += keyHTML(rc, b, k, keyId(i)).replace('class="el ', 'class="el nd ')));
  return `<div class="api-doc rdoc">${head}${legend()}<div class="rvscroll"><div class="rvwrap"><div class="rv" data-rv="${esc(b.id)}">${nodes}</div></div></div></div>`;
}

/** The narrow layout: each key with its writers above and its readers below. */
function stacked(rc: RC, b: RedisBlock, m: Drawn): string {
  const row = (e: Drawn['edges'][number]) => {
    const w = m.who.get((e.read ? e.to : e.from).slice(2))!;
    return `<div class="rs-e${e.read ? ' r' : ''}" style="--c:${e.color}">${whoHTML(w, e.read ? e.to : e.from)}<span class="rs-l"><span class="lb">${esc(e.cmd)}</span>${e.field ? `<code>${esc(e.field)}</code>` : ''}</span></div>`;
  };
  return `<div class="rstack">${b.keys
    .map((k, i) => {
      const id = keyId(i);
      const w = m.edges.filter(e => e.to === id);
      const r = m.edges.filter(e => e.from === id);
      return `<div class="rs-key">${w.length ? `<div class="rs-side">${w.map(row).join('')}</div>` : ''}${keyHTML(rc, b, k, id)}${r.length ? `<div class="rs-side">${r.map(row).join('')}</div>` : ''}</div>`;
    })
    .join('')}</div>`;
}

/* ---------------- ELK ---------------- */

interface ElkPoint {
  x: number;
  y: number;
}
interface ElkResult {
  width: number;
  height: number;
  children: { id: string; x: number; y: number; width: number; height: number }[];
  edges: { id: string; sections?: { startPoint: ElkPoint; endPoint: ElkPoint; bendPoints?: ElkPoint[] }[]; labels?: { text: string; x: number; y: number; width: number; height: number }[] }[];
}
interface Elk {
  layout(graph: object): Promise<ElkResult>;
}

let lib: Promise<Elk> | null = null;
const loadElk = () =>
  (lib ??= new Promise<Elk>((ok, no) => {
    const s = document.createElement('script');
    s.src = '/vendor/elk.js';
    s.onload = () => ok(new (window as unknown as { ELK: new () => Elk }).ELK());
    s.onerror = () => {
      lib = null;
      s.remove();
      no(new Error('elkjs did not load'));
    };
    document.head.append(s);
  }));

/** Layouts by their input: a redraw of the same block with the same sizes is placed at once. The last few only. */
const laid = new Map<string, ElkResult>();
const MAX_LAID = 20;

const LAYOUT = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '70',
  'elk.spacing.nodeNode': '22',
  'elk.spacing.edgeEdge': '14',
  'elk.spacing.edgeLabel': '4',
  'elk.layered.spacing.edgeNodeBetweenLayers': '18',
  'elk.edgeLabels.inline': 'true',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
};

let ctx: CanvasRenderingContext2D | null = null;
const labelWidth = (s: string) => {
  ctx ??= document.createElement('canvas').getContext('2d')!;
  ctx.font = '500 10px ui-monospace, monospace';
  return Math.ceil(ctx.measureText(s).width) + 10;
};

/**
 * Places every Redis diagram under `root` that is not placed yet; `done` is called after each one. A diagram
 * that is not shown (its pane hidden) has no sizes to measure: it is left for when it is, and called again then.
 */
export function layoutRedis(rc: RC, root: HTMLElement, done: () => void): void {
  for (const rv of root.querySelectorAll<HTMLElement>('.rv:not(.laid):not(.laying)')) {
    const b = rc.data.doc.nodes.find((n): n is RedisBlock => 'kind' in n && n.kind === 'redis' && n.id === rv.dataset.rv) as RedisBlock | undefined;
    if (!b) continue;
    const m = model(rc, b);
    const els = new Map<string, HTMLElement>();
    for (const e of rv.querySelectorAll<HTMLElement>('.nd')) els.set(e.dataset.id!, e);
    if ([...els.values()].some(e => !e.offsetWidth || !e.offsetHeight)) continue;
    const size = (id: string) => ({ width: els.get(id)!.offsetWidth, height: els.get(id)!.offsetHeight });
    const rowY = (k: RedisKey, field: string) => (field ? HEAD + k.fields.findIndex(f => f.name === field) * ROW + ROW / 2 : HEAD / 2);
    const children: object[] = [];
    for (const [id] of els) if (id.startsWith('w:')) children.push({ id, ...size(id), layoutOptions: { 'elk.layered.layering.layerConstraint': 'FIRST' } });
    for (const [id] of els) if (id.startsWith('r:')) children.push({ id, ...size(id), layoutOptions: { 'elk.layered.layering.layerConstraint': 'LAST' } });
    const port = (key: string, side: 'in' | 'out', field: string) => `${key}.${side}.${field || 'key'}`;
    for (const [id, k] of m.keyIds) {
      const ports = new Map<string, object>();
      for (const e of m.edges) {
        if (e.to === id) ports.set(port(id, 'in', e.field), { id: port(id, 'in', e.field), x: 0, y: rowY(k, e.field), width: 1, height: 1, layoutOptions: { 'elk.port.side': 'WEST' } });
        if (e.from === id) ports.set(port(id, 'out', e.field), { id: port(id, 'out', e.field), x: size(id).width, y: rowY(k, e.field), width: 1, height: 1, layoutOptions: { 'elk.port.side': 'EAST' } });
      }
      children.push({ id, ...size(id), ports: [...ports.values()], layoutOptions: { 'elk.portConstraints': 'FIXED_POS' } });
    }
    const edges = m.edges.map((e, i) => ({
      id: `e${i}`,
      sources: [m.keyIds.has(e.from) ? port(e.from, 'out', e.field) : e.from],
      targets: [m.keyIds.has(e.to) ? port(e.to, 'in', e.field) : e.to],
      labels: [{ text: e.cmd, width: labelWidth(e.cmd), height: 16 }],
    }));
    const graph = { id: 'root', layoutOptions: LAYOUT, children, edges };
    const key = JSON.stringify(graph);
    const put = (g: ElkResult) => {
      if (!rv.isConnected) return;
      draw(rv, m, g);
      done();
    };
    const known = laid.get(key);
    if (known) {
      put(known);
      continue;
    }
    rv.classList.add('laying');
    void loadElk()
      .then(elk => elk.layout(graph))
      .then(g => {
        laid.set(key, g);
        if (laid.size > MAX_LAID) laid.delete(laid.keys().next().value!);
        put(g);
      })
      .catch(() => {
        // Without ELK, the keys stand as on a phone, each with its writers and readers.
        const box = rv.closest('.rvscroll');
        if (!rv.isConnected || !box) return;
        box.outerHTML = `<div class="rnote">${esc(T('The diagram layout (elkjs) could not be loaded: the keys are listed instead.', '圖的排版（elkjs）載入失敗：改為逐一列出 key。'))}</div>${stacked(rc, b, m)}`;
        done();
      });
  }
}

function draw(rv: HTMLElement, m: Drawn, g: ElkResult): void {
  const els = new Map<string, HTMLElement>();
  for (const e of rv.querySelectorAll<HTMLElement>('.nd')) els.set(e.dataset.id!, e);
  for (const n of g.children) Object.assign(els.get(n.id)!.style, { left: `${n.x}px`, top: `${n.y}px`, width: `${n.width}px` });
  const ends = (i: number) => {
    const e = m.edges[i]!;
    return `${e.from} ${e.to}`;
  };
  let svg = `<svg width="${g.width}" height="${g.height}" aria-hidden="true">`;
  let labels = '';
  for (const e of g.edges) {
    const i = Number(e.id.slice(1));
    const me = m.edges[i]!;
    const cls = `${me.read ? 'r' : 'w'}${me.bad ? ' bad' : ''}`;
    for (const s of e.sections ?? []) {
      const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      const d = `M${pts.map(p => `${p.x} ${p.y}`).join(' L')}`;
      const end = pts.at(-1)!;
      svg += `<path data-ends="${esc(ends(i))}" class="${cls}" stroke="${me.color}" d="${d}"/><path data-ends="${esc(ends(i))}" class="hd" stroke="${me.color}" d="M${end.x - 8} ${end.y - 4} L${end.x - 1} ${end.y} L${end.x - 8} ${end.y + 4}"/>`;
    }
    for (const l of e.labels ?? []) labels += `<div class="lb" data-ends="${esc(ends(i))}" style="left:${l.x + l.width / 2}px;top:${l.y + l.height / 2}px;background:${me.color}">${esc(l.text)}</div>`;
  }
  rv.querySelectorAll(':scope > svg, :scope > .lb').forEach(x => x.remove());
  rv.insertAdjacentHTML('afterbegin', `${svg}</svg>`);
  rv.insertAdjacentHTML('beforeend', labels);
  Object.assign(rv.style, { width: `${g.width}px`, height: `${g.height}px` });
  const wrap = rv.parentElement!;
  wrap.dataset.w = String(Math.ceil(g.width));
  wrap.dataset.h = String(Math.ceil(g.height));
  rv.classList.remove('laying');
  rv.classList.add('laid');
  if (!rv.dataset.hover) {
    rv.dataset.hover = '1';
    rv.addEventListener('mouseover', ev => focus(rv, (ev.target as Element).closest<HTMLElement>('.nd')?.dataset.id ?? null));
    rv.addEventListener('mouseleave', () => focus(rv, null));
  }
}

/** Hovering a box keeps only its edges and the boxes at their other ends lit. */
function focus(rv: HTMLElement, id: string | null): void {
  const all = rv.querySelectorAll<HTMLElement | SVGElement>('[data-ends],.nd');
  if (!id) {
    rv.classList.remove('focus');
    all.forEach(x => x.classList.remove('dim'));
    return;
  }
  const near = new Set([id]);
  rv.querySelectorAll<HTMLElement | SVGElement>('[data-ends]').forEach(x => {
    const e = x.dataset.ends!.split(' ');
    if (e.includes(id)) e.forEach(v => near.add(v));
  });
  rv.classList.add('focus');
  all.forEach(x => x.classList.toggle('dim', x.dataset.ends ? !x.dataset.ends.split(' ').includes(id) : !near.has(x.dataset.id!)));
}
