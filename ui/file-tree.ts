// The tree under Document in the left rail: design.md, the reference pages and the design's own files in
// folders (GET api/files, kept fresh by `files:changed`). Folders open and close, which this browser keeps;
// each node has a ⋯ menu; files and whole folders are dropped on it or picked with "+ Add files", one file
// per request; a click shows a node in the middle (ui/file-view.ts). On a phone it is a card under the rail
// while Document is the view.

import type { Node } from '../src/files.ts';
import { dropped, MAX_BYTES, reason } from './drop-files.ts';
import { T, Tf } from './i18n.ts';
import { edit as editRefs, reread, startReview } from './refs-modal.ts';
import { api, groupedRefs, issueChanged, onConfluence, pageReads, issueState, pageName, S, UI, updated, whyRefused, type DocView } from './state.ts';
import { $, esc, store, toast } from './util.ts';

type Page = DocView['refs']['pages'][number];

const ICON: Record<string, string> = {
  md: '<svg viewBox="0 0 16 16"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 1.8V5.3h3.5M6 8.5h4.5M6 11h3"/></svg>',
  sheet: '<svg viewBox="0 0 16 16"><path d="M3 2.5h10v11H3zM3 6.2h10M3 9.8h10M7.3 2.5v11"/></svg>',
  page: '<svg viewBox="0 0 16 16"><path d="M3 2.5h10v11H3z"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3"/></svg>',
  dir: '<svg viewBox="0 0 16 16"><path d="M1.8 4.2c0-.8.6-1.4 1.4-1.4h3l1.4 1.6h5.2c.8 0 1.4.6 1.4 1.4v6.5c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4z"/></svg>',
  dirOpen: '<svg viewBox="0 0 16 16"><path d="M1.8 12V4.2c0-.8.6-1.4 1.4-1.4h3l1.4 1.6h4.6c.8 0 1.4.6 1.4 1.4v1"/><path d="M1.8 12.4 3.6 7.6c.2-.5.6-.8 1.1-.8h9.2c.6 0 1 .6.8 1.1l-1.6 4.5c-.2.5-.6.8-1.1.8H2.5"/></svg>',
};
const CHEVRON = '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4"/></svg>';
const LINK_ICON = '<svg viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1"/></svg>';

let tree: Node[] = [];
let box: HTMLElement | null = null;
let picker: HTMLInputElement | null = null;
let last = '';
/** The node whose ⋯ menu is open, and whether it lists the folders to move to. */
let menu: string | null = null;
/** The menu was opened from the keyboard: its first item takes the focus. */
let menuByKey = false;
let moving = false;
/** A folder being renamed, or asked about before it is removed. */
let renaming: string | null = null;
let asking: string | null = null;
/** The phone's file picker is open. */
let picking = false;
/** Where the picker's files go, and the file they replace. */
let pickInto: string | undefined;
let pickReplace: string | null = null;
/** Paths added since the page opened, marked new. */
const fresh = new Set<string>();
/** A drag over the tree: the folder under the pointer (undefined: the top of Files) and what is dragged. */
let drag: { into: string | undefined; what: string } | null = null;

let hooks = { show: (_id: string | null) => {}, versions: () => {}, exportAll: () => {}, filesChanged: () => {} };

const phone = () => matchMedia('(max-width: 860px)').matches;
const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const pages = (): Page[] => S.data?.refs.pages ?? [];
/** A Figma file or any other link: opened in a new tab, never read. */
const linkOnly = (p: Page) => p.kind === 'figma' || p.kind === 'link';

/** What a round hands the agent (GET api/context): the keys it reads, and how much of the budget they take. */
let ctx: { read: Set<string>; bytes: number; budget: number } | null = null;

/** Asks again what the agent reads; the tree is drawn again with it. */
export async function loadContext(): Promise<void> {
  try {
    const r = await api<{ read: string[]; bytes: number; budget: number }>('GET', 'api/context');
    ctx = { read: new Set(r.read), bytes: r.bytes, budget: r.budget };
  } catch {
    ctx = null;
  }
  renderTree();
}
/** What a reference page is called: a Specfit design by its name, any other page by the title in its address. */
export const refName = (p: Page) =>
  p.kind === 'issue' ? `#${/\/(\d+)(?:[/?#]|$)/.exec(new URL(p.url).pathname)?.[1] ?? ''}${p.issue ? ` ${p.issue.title}` : ''}` : p.role === 'design' && p.seen?.name ? p.seen.name : pageName(p.url);
export const refOf = (id: string) => pages().find(p => `ref:${p.url}` === id);

/** The file at `path`, as the last listing has it. */
export function fileNode(path: string): Extract<Node, { type: 'file' }> | null {
  const walk = (ns: Node[]): Extract<Node, { type: 'file' }> | null => {
    for (const n of ns) {
      if (n.type === 'file' && n.path === path) return n;
      if (n.type === 'dir') {
        const f = walk(n.children);
        if (f) return f;
      }
    }
    return null;
  };
  return walk(tree);
}

const exists = (id: string) => (id.startsWith('ref:') ? !!refOf(id) : !!fileNode(id.slice(5)));
const folders = (ns: Node[] = tree): string[] => ns.flatMap(n => (n.type === 'dir' ? [n.path, ...folders(n.children)] : []));
const fileCount = () => tree.reduce((n, c) => n + (c.type === 'dir' ? c.count : 1), 0);

/* ---------- which folders are open, kept in this browser ---------- */

const openKey = () => `sf-tree-open:${S.data?.name ?? ''}`;
function opened(): Set<string> {
  try {
    const v = JSON.parse(store.get(openKey()) ?? 'null') as unknown;
    if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === 'string'));
  } catch {
    // not ours: the defaults
  }
  return new Set(['refs', 'files']);
}
function setOpen(id: string, on: boolean): void {
  const s = opened();
  if (on) s.add(id);
  else s.delete(id);
  store.set(openKey(), JSON.stringify([...s]));
}

/* ---------- drawing ---------- */

function menuHTML(id: string): string {
  const item = (act: string, t: string, sub = '', red = false, extra = '') =>
    `<button class="vitem" role="menuitem" data-act="${act}"${extra}><span><div class="vt"${red ? ' style="color:var(--red)"' : ''}>${esc(t)}</div>${sub ? `<div class="vw">${esc(sub)}</div>` : ''}</span></button>`;
  let items = '';
  if (id === 'design') items = item('versions', T('Versions', '版本紀錄')) + item('export', T('Export', '匯出'));
  else if (id.startsWith('ref:') && refOf(id) && (linkOnly(refOf(id)!) || (refOf(id)!.kind === 'page' && !onConfluence(refOf(id)!)))) {
    items = item('open', T('Open', '打開')) + item('remove-ref', T('Remove', '移除'), '', true);
  } else if (id.startsWith('ref:') && refOf(id)?.kind === 'issue') {
    const p = refOf(id)!;
    items =
      (p.follow ? item('reread', T('Read again', '重新讀取'), T('Nothing changes when its content is the same', '內容沒變就不動')) : '') +
      (p.follow ? item('follow', T('Stop following', '不再追蹤'), T('Keeps the snapshot as it is', '保留現在的快照')) : item('follow', T('Follow again', '恢復追蹤'), T('Read it again now', '現在再讀一次'))) +
      item('open', T('Open on GitHub', '在 GitHub 打開')) +
      item('remove-ref', T('Remove', '移除'), '', true);
  } else if (id.startsWith('ref:')) {
    const p = refOf(id);
    if (!p) return '';
    const v = p.seen ? `v${p.seen.version}` : '';
    if (updated(p)) items += item('review', T('Review changes', '檢視改動'), Tf('{a} → {b}; what it touches becomes points to confirm', '{a} → {b}，影響到的地方變成待確認', { a: v, b: `v${p.latest}` }));
    items += p.follow
      ? item('follow', T('Stop following', '不再追蹤'), v ? Tf('Stays at {v}', '停在 {v}', { v }) : '')
      : item('follow', T('Follow again', '恢復追蹤'), T('From the version on Confluence now', '從現在 Confluence 上的版本開始'));
    items += item('open', T('Open in Confluence', '在 Confluence 打開')) + item('remove-ref', T('Remove', '移除'), '', true);
  } else if (id.startsWith('file:') && moving) {
    const path = id.slice(5);
    const here = dirname(path);
    items = ['', ...folders()]
      .filter(f => f !== here)
      .map(f => item('to', `${f || T('Files', '檔案')}/`, '', false, ` data-to="${esc(f)}"`))
      .join('');
    if (!items) items = `<div class="vitem"><span><div class="vw">${esc(T('No other folder', '沒有別的資料夾'))}</div></span></div>`;
  } else if (id.startsWith('file:')) {
    items =
      item('replace', T('Replace with a new version', '換一個新版本'), T('Upload a file to take its place', '上傳同名檔案取代它')) +
      item('move', T('Move to folder…', '移到資料夾…')) +
      item('download', T('Download', '下載')) +
      item('remove', T('Remove', '移除'), '', true);
  } else items = item('add-here', T('Add files here', '加檔案到這裡')) + item('rename', T('Rename', '重新命名')) + item('remove-dir', T('Remove the folder', '移除整個資料夾'), T('Its files go with it', '裡面的檔案一起移除'), true);
  return `<div class="popmenu fmenu" role="menu">${items}</div>`;
}

const more = (id: string) => {
  const name = T('More', '更多');
  return `<span class="fm${menu === id ? ' open' : ''}" data-fm="${esc(id)}" role="button" tabindex="0" aria-haspopup="menu" aria-expanded="${menu === id}" aria-label="${esc(name)}" title="${esc(name)}">⋯</span>${menu === id ? menuHTML(id) : ''}`;
};

const pad = (lv: number) => `style="--lv:${lv}"`;

function fileRow(id: string, lv: number, icon: string, name: string, extra = '', cls = '', tip = name): string {
  const on = UI.view === 'prose' && (UI.node ?? 'design') === id;
  return `<div class="fnode${on ? ' on' : ''}${cls}" ${pad(lv)} role="treeitem" tabindex="0" data-node="${esc(id)}" title="${esc(tip)}"><span class="fch"></span><span class="fi">${ICON[icon]}</span><span class="fn">${esc(name)}</span>${extra}${more(id)}</div>`;
}

/** A group of references is open unless it was closed; any other folder is closed unless it was opened. */
const isOpen = (id: string) => (id.startsWith('refs/') ? !opened().has(`-${id}`) : opened().has(id));

function dirRow(id: string, lv: number, name: string, count: number, kids: string, addable = true, host = ''): string {
  const open = isOpen(id);
  // A group of references is a heading, not a folder: no folder icon.
  const group = id.startsWith('refs/');
  const path = id.slice(6);
  let head: string;
  if (addable && asking === path) {
    head = `<span class="fn">${esc(Tf('Remove {d}/ and its {n} files?', '移除 {d}/ 和裡面 {n} 個檔案？', { d: name, n: count }))}</span><span class="fask"><button class="btn sm" data-yes style="color:var(--red)">${esc(T('Remove', '移除'))}</button><button class="btn sm" data-no>${esc(T('Cancel', '取消'))}</button></span>`;
  } else {
    const label = addable && renaming === path ? `<input class="frename" aria-label="${esc(T('New name', '新名稱'))}">` : `<span class="fn">${esc(name)}${host ? `<span class="fhost">${esc(host)}</span>` : ''}</span>`;
    head = `${label}<span class="fc">${count}</span>${addable ? more(id) : ''}`;
  }
  const target = drag && drag.into !== undefined && `files/${drag.into}` === id ? ' target' : '';
  return `<div class="fdir${open ? ' open' : ''}" role="group"><div class="fnode fhead${target}" ${pad(lv)} role="treeitem" aria-expanded="${open}" tabindex="0" data-dir="${esc(id)}"><span class="fch">${CHEVRON}</span>${group ? '' : `<span class="fi">${open ? ICON.dirOpen : ICON.dir}</span>`}${head}</div><div class="fkids">${kids}</div></div>`;
}

const iconOf = (name: string) => (/\.(xlsx?|csv|tsv|numbers|ods)$/i.test(name) ? 'sheet' : 'md');

function filesHTML(ns: Node[], lv: number): string {
  return ns
    .map(n =>
      n.type === 'dir'
        ? dirRow(`files/${n.path}`, lv, n.name, n.count, filesHTML(n.children, lv + 1))
        : fileRow(`file:${n.path}`, lv, iconOf(n.name), n.name, (fresh.has(n.path) ? `<span class="fnew">${esc(T('new', '新加'))}</span>` : '') + fileDot(n.path), '', `files/${n.path}`),
    )
    .join('');
}

const KB = (n: number) => `${Math.round(n / 1024)}`;

/** Whether the agent reads a node: every round (solid), only when the design is written (half), or not at all (hollow). */
function dot(state: 'read' | 'write' | 'no', tip: string): string {
  return `<span class="fdot ${state}" title="${esc(tip)}"></span>`;
}

function refDot(p: Page): string {
  if (linkOnly(p)) return dot('no', T('A link only: the agent sees the address, not what it says', '只存連結：agent 只看得到網址'));
  if (p.kind === 'issue') {
    const key = p.seen ? `references/${p.seen.source.slice('source/'.length)}` : '';
    if (!p.seen) return dot('no', T('Not read yet: the agent gets it after the first read', '還沒讀進來：第一次讀到後 agent 才拿得到'));
    if (ctx && !ctx.read.has(key)) return dot('no', T('Left out: the files the agent reads are over 100 KB together', '沒帶上：agent 讀的檔案加起來超過 100 KB'));
    return dot('read', T('The agent reads its snapshot every round', '每一輪 agent 都會讀它的快照'));
  }
  if (pageReads(p) === 'no') return dot('no', T('The agent gets only its address; mark it as a PRD or a Design to have it read when the design is written', 'agent 只拿到網址；標成 PRD 或 Design，產生 design 時才會讀'));
  return dot('write', T('Read when the design is written or regenerated; Discuss and chat do not read it', '產生、重新產生 design 時讀；討論和對話不讀'));
}

function fileDot(path: string): string {
  if (!ctx) return '';
  if (ctx.read.has(`files/${path}`)) return dot('read', T('The agent reads it every round', '每一輪 agent 都會讀它'));
  return dot('no', T('Not read: not text, or over the 100 KB the agent reads; the agent sees only its name', '沒讀：不是文字檔，或超過 agent 讀的 100 KB；agent 只看到檔名'));
}

function linkRow(p: Page, lv: number): string {
  let name = p.url;
  try {
    const u = new URL(p.url);
    name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? u.host).replace(/\+/g, ' ') || u.host;
  } catch {
    // the address as it is
  }
  const on = UI.view === 'prose' && UI.node === `ref:${p.url}`;
  return `<div class="fnode flink${on ? ' on' : ''}" ${pad(lv)} role="treeitem" tabindex="0" data-node="${esc(`ref:${p.url}`)}" title="${esc(p.url)}"><span class="fch"></span><span class="fi">${LINK_ICON}</span><span class="fn">${esc(name)}</span>${refDot(p)}${more(`ref:${p.url}`)}</div>`;
}

function refsHTML(): string {
  return groupedRefs(pages())
    .map(g => dirRow(`refs/${g.key}`, 1, g.name, g.refs.length, g.refs.map(p => (linkOnly(p) ? linkRow(p, 2) : refRow(p, 2))).join(''), false, g.host))
    .join('');
}

function contextHTML(): string {
  if (!ctx) return '';
  const tip = T('Every round of Discuss, chat, Apply and Regenerate takes these; past 100 KB the rest is named only', '討論、對話、套用評論、重新產生，每一輪都帶這些；超過 100 KB 的部分只列名稱');
  return `<div class="fctx" title="${esc(tip)}">${dot('read', '')}<span>${esc(Tf('The agent reads {n} · {a}/{b} KB', 'agent 會讀 {n} 項 · {a}/{b} KB', { n: ctx.read.size, a: KB(ctx.bytes), b: KB(ctx.budget) }))}</span>${dot('no', '')}<span>${esc(T('not read', '不讀'))}</span></div>`;
}

function issueRow(p: Page, lv = 1): string {
  const st = issueChanged(p)
    ? `<span class="fv upd" title="${esc(T('The content changed since the last read', '上次讀取後內容變了'))}">${esc(T('new', '新'))}</span>`
    : p.issue
      ? `<span class="fv">${esc(issueState(p.issue.state).toLowerCase())}</span>`
      : '';
  const tip = p.follow ? p.url : `${p.url}\n${T('Not followed', '不再追蹤')}`;
  return fileRow(`ref:${p.url}`, lv, 'page', refName(p), st + refDot(p), p.follow ? '' : ' off', tip);
}

function refRow(p: Page, lv = 1): string {
  if (p.kind === 'issue') return issueRow(p, lv);
  const tag = p.role === 'prd' ? '<span class="fk prd">PRD</span>' : p.role === 'design' ? '<span class="fk des">Design</span>' : '';
  const ver = updated(p)
    ? `<span class="fv upd" title="${esc(Tf('You use v{a}; Confluence now has v{b}', '你用的是 v{a}，Confluence 上現在是 v{b}', { a: p.seen!.version, b: p.latest! }))}">→v${p.latest}</span>`
    : p.seen
      ? `<span class="fv">v${p.seen.version}</span>`
      : '';
  const tip = p.follow ? p.url : `${p.url}\n${T('Not followed', '不再追蹤')}`;
  return fileRow(`ref:${p.url}`, lv, 'page', refName(p), tag + ver + refDot(p), p.follow ? '' : ' off', tip);
}

function addHTML(): string {
  if (drag) {
    const to = drag.into ?? T('Files', '檔案');
    return `<div class="fadd" style="border-color:var(--accent-line);color:var(--fg)">${esc(Tf('Drop to add {what} to {to}/', '放開，加入 {what} 到 {to}/', { what: drag.what, to }))}</div>`;
  }
  if (picking && phone()) return `<button class="fadd" style="border-color:var(--accent-line);color:var(--fg);background:var(--accent-bg)">${esc(T('+ Add files (tap here to pick them)', '＋ 加檔案（手機上點這裡選檔案）'))}</button>`;
  return `<button class="fadd" title="${esc(T('You can also drop files or a whole folder here', '也可以把檔案或整個資料夾直接拖到這裡'))}">${esc(T('+ Add files', '＋ 加檔案'))}</button>`;
}

function treeHTML(d: DocView): string {
  const ps = pages();
  return (
    contextHTML() +
    fileRow('design', 0, 'md', 'design.md', `<span class="fv">v${d.version}</span>`) +
    dirRow('refs', 0, T('References', '參考'), ps.length, refsHTML(), false) +
    dirRow('files', 0, T('Files', '檔案'), fileCount(), filesHTML(tree, 1), false) +
    addHTML()
  );
}

/** Draws the tree again when anything in it changed. */
export function renderTree(): void {
  if (!box || !S.data) return;
  // What was shown is gone: design.md again.
  if (UI.node && !exists(UI.node) && !changing) queueMicrotask(() => UI.node && !exists(UI.node) && !changing && hooks.show(null));
  box.hidden = phone() && UI.view !== 'prose';
  box.classList.toggle('drop', !!drag);
  const html = treeHTML(S.data);
  if (html === last) return;
  last = html;
  box.innerHTML = html;
  placeMenu();
  if (menuByKey) box.querySelector<HTMLElement>('.fmenu .vitem')?.focus();
  menuByKey = false;
  const input = box.querySelector<HTMLInputElement>('.frename');
  if (input && renaming) {
    input.value = basename(renaming);
    input.focus();
    input.select();
  }
}

/**
 * The open menu, fixed on the screen beside its row (on a phone, under it): the tree scrolls, and would
 * cut off a menu inside it.
 */
function placeMenu(): void {
  const m = box?.querySelector<HTMLElement>('.fmenu');
  const row = m?.closest('.fnode')?.getBoundingClientRect();
  if (!m || !row || !box) return;
  // A row scrolled out of the tree takes its menu with it, rather than leave it pinned to the edge of the screen.
  const seen = box.getBoundingClientRect();
  if (row.bottom <= seen.top || row.top >= seen.bottom) {
    menu = null;
    moving = false;
    return renderTree();
  }
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  let left = row.right + 6;
  let top = Math.max(8, Math.min(row.top - 6, innerHeight - h - 8));
  if (phone()) {
    left = row.right - w;
    top = row.bottom + 4 + h > innerHeight - 8 ? Math.max(8, row.top - 4 - h) : row.bottom + 4;
  }
  Object.assign(m.style, { position: 'fixed', left: `${Math.max(8, left)}px`, top: `${top}px`, right: 'auto', bottom: 'auto' });
}

/** Puts the tree in its place: under Document in the rail, or on a phone under the rail. */
export function placeTree(): void {
  if (!box) return;
  const rail = $('#rail');
  if (phone()) {
    if (box.previousElementSibling !== rail) rail.after(box);
  } else {
    const doc = rail.querySelector('.vbtn[data-view="prose"]');
    if (doc && doc.nextElementSibling !== box) doc.after(box);
  }
  renderTree();
}

export function setTree(t: Node[]): void {
  tree = t;
  // While a change of ours is out, its answer says where the node went (the event may come first).
  const gone = !!UI.node && !exists(UI.node);
  if (gone && !changing) hooks.show(null);
  // A node not there (yet) is not read again.
  if (!gone || !changing) hooks.filesChanged();
  renderTree();
  void loadContext();
}

export async function loadTree(): Promise<void> {
  try {
    setTree((await api<{ tree: Node[] }>('GET', 'api/files')).tree);
  } catch (e) {
    toast(Tf('Could not list the files: {m}', '讀不到檔案清單：{m}', { m: (e as Error).message }));
  }
}

/* ---------- adding files ---------- */

/** Sends each file on its own and says in one toast which were not added, and why. */
async function upload(items: { path: string; file: File }[], into?: string, replace = false): Promise<void> {
  const refused: { path: string; why: string; code?: string }[] = [];
  const added: string[] = [];
  const big = { why: 'larger than 20 MB', code: 'size' };
  let busy = '';
  for (const it of items) {
    if (it.file.size > MAX_BYTES) {
      refused.push({ path: it.path, ...big });
      continue;
    }
    // A round started: the rest are not sent, and are named with the rest.
    if (busy) {
      refused.push({ path: it.path, why: busy, code: 'busy' });
      continue;
    }
    const form = new FormData();
    form.append('file', it.file, it.path);
    if (into) form.append('into', into);
    if (replace) form.append('replace', '1');
    try {
      const r = await fetch('api/files', { method: 'POST', body: form });
      if (r.status === 413) {
        refused.push({ path: it.path, ...big });
        continue;
      }
      const text = await r.text();
      const j = (text ? JSON.parse(text) : {}) as { error?: string; added?: string[]; refused?: { path: string; why: string; code?: string }[]; tree?: Node[] };
      if (r.status === 409) {
        busy = j.error ?? '409';
        refused.push({ path: it.path, why: busy, code: 'busy' });
        continue;
      }
      if (!r.ok) {
        refused.push({ path: it.path, why: j.error ?? String(r.status) });
        continue;
      }
      added.push(...(j.added ?? []));
      refused.push(...(j.refused ?? []));
      if (j.tree) tree = j.tree;
    } catch (e) {
      refused.push({ path: it.path, why: (e as Error).message });
    }
  }
  for (const a of added) {
    fresh.add(a);
    // The folders it went into open, so it shows.
    for (let d = dirname(a); d; d = dirname(d)) setOpen(`files/${d}`, true);
  }
  if (added.length) setOpen('files', true);
  setTree(tree);
  if (added.length) toast(Tf('Added {n} file(s)', '已加入 {n} 個檔案', { n: added.length }), 'ok');
  if (refused.length) {
    const list = refused.map(r => T(`${r.path} (${reason(r)})`, `${r.path}（${reason(r)}）`)).join(T('; ', '、'));
    setTimeout(() => toast(Tf('Not added: {list}', '沒有加入：{list}', { list }), 'long'), added.length ? 300 : 0);
  }
}

/** The files folder a drop at `t` goes into; undefined: the top of Files. */
function folderAt(t: EventTarget | null): string | undefined {
  const d = (t as Element | null)?.closest?.('.fdir');
  const id = d?.querySelector(':scope > .fhead')?.getAttribute('data-dir') ?? '';
  return id.startsWith('files/') ? id.slice(6) : undefined;
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

function dragWhat(dt: DataTransfer): string {
  const name = dt.files[0]?.name;
  const n = dt.items.length;
  if (n === 1 && name) return name;
  return n ? Tf('{n} items', '{n} 個項目', { n }) : T('the files', '檔案');
}

function setDrag(next: typeof drag): void {
  if (JSON.stringify(next) === JSON.stringify(drag)) return;
  drag = next;
  if (!box || !drag) return renderTree();
  // Marked in place: the rows under the pointer stay the ones the drop lands on.
  box.classList.add('drop');
  for (const h of box.querySelectorAll<HTMLElement>('.fhead')) h.classList.toggle('target', drag.into !== undefined && h.dataset.dir === `files/${drag.into}`);
  const add = box.querySelector<HTMLElement>('.fadd');
  const tmp = document.createElement('div');
  tmp.innerHTML = addHTML();
  const now = tmp.firstElementChild as HTMLElement;
  if (add) {
    add.textContent = now.textContent;
    add.setAttribute('style', now.getAttribute('style') ?? '');
    add.removeAttribute('title');
  }
  last = '';
}

function pick(into: string | undefined, replace: string | null = null): void {
  if (!picker) return;
  pickInto = into;
  pickReplace = replace;
  picker.multiple = !replace;
  picking = true;
  renderTree();
  picker.click();
}

function picked(): void {
  const files = [...(picker?.files ?? [])];
  picking = false;
  if (picker) picker.value = '';
  renderTree();
  if (!files.length) return;
  if (pickReplace) void upload([{ path: basename(pickReplace), file: files[0]! }], dirname(pickReplace) || undefined, true);
  else void upload(files.map(f => ({ path: f.name, file: f })), pickInto);
}

/* ---------- the ⋯ menus ---------- */

/** `from` is now `to`: a folder open stays open, a file shown stays shown. */
function moved(from: string, to: string): void {
  const re = (x: string, prefix: string) => (x === `${prefix}${from}` || x.startsWith(`${prefix}${from}/`) ? `${prefix}${to}${x.slice(prefix.length + from.length)}` : x);
  store.set(openKey(), JSON.stringify([...opened()].map(id => re(id, 'files/'))));
  if (UI.node) UI.node = re(UI.node, 'file:');
}

/** A move or remove with no answer after this long is given up: the page goes on, and says so. */
const CHANGE_WAIT_MS = 30_000;

let changing = 0;
async function change(method: string, b: Record<string, unknown>, done?: (r: { tree: Node[]; trash?: string }) => void): Promise<void> {
  changing++;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), CHANGE_WAIT_MS);
  let r: { tree: Node[]; trash?: string };
  try {
    r = await api<{ tree: Node[]; trash?: string }>(method, 'api/files', b, stop.signal);
  } catch (e) {
    toast(
      stop.signal.aborted
        ? T('Specfit did not answer in 30 seconds; reload the page to see where the files are', 'Specfit 30 秒都沒有回應；重新載入頁面，看看檔案現在在哪裡')
        : whyRefused(e, T('The agent is working; change the files when it is done', 'agent 正在處理，等它結束再改檔案')),
    );
    return;
  } finally {
    clearTimeout(timer);
    changing--;
  }
  if (method === 'PATCH') moved(String(b.from), String(b.to));
  setTree(r.tree);
  done?.(r);
}

function act(a: HTMLElement): void {
  const id = menu ?? '';
  const name = a.dataset.act;
  if (name === 'move') {
    moving = true;
    return renderTree();
  }
  menu = null;
  moving = false;
  renderTree();
  const p = refOf(id);
  const path = id.startsWith('file:') ? id.slice(5) : id.slice(6);
  switch (name) {
    case 'versions':
      return hooks.versions();
    case 'export':
      return hooks.exportAll();
    case 'review':
      if (p) void startReview(p.url);
      return;
    case 'follow':
      if (p) void editRefs('PATCH', { url: p.url, follow: !p.follow }).then(renderTree);
      return;
    case 'open':
      if (p) window.open(p.url, '_blank', 'noopener');
      return;
    case 'reread':
      if (p) void reread(p.url).then(renderTree);
      return;
    case 'remove-ref':
      if (p) void editRefs('DELETE', { url: p.url }).then(renderTree);
      return;
    case 'replace':
      return pick(undefined, path);
    case 'to': {
      const to = a.dataset.to ? `${a.dataset.to}/${basename(path)}` : basename(path);
      return void change('PATCH', { from: path, to }, () => {
        if (UI.node === id) hooks.show(`file:${to}`);
      });
    }
    case 'download': {
      const link = document.createElement('a');
      link.href = `api/files/raw?path=${encodeURIComponent(path)}`;
      link.download = basename(path);
      link.click();
      return;
    }
    case 'remove':
      return void change('DELETE', { path }, r => toast(Tf('{f} moved to the trash: {t}', '{f} 已移到垃圾桶：{t}', { f: basename(path), t: r.trash ?? '' })));
    case 'add-here':
      return pick(path);
    case 'rename':
      renaming = path;
      last = '';
      return renderTree();
    case 'remove-dir':
      asking = path;
      return renderTree();
  }
}

function rename(input: HTMLInputElement): void {
  const from = renaming;
  renaming = null;
  const name = input.value.trim();
  renderTree();
  if (!from || !name || name === basename(from)) return;
  const parent = dirname(from);
  void change('PATCH', { from, to: parent ? `${parent}/${name}` : name });
}

/* ---------- wiring ---------- */

export function initTree(h: typeof hooks): void {
  hooks = h;
  box = document.createElement('div');
  box.className = 'ftree';
  box.id = 'ftree';
  box.setAttribute('role', 'tree');
  box.setAttribute('aria-label', T('What the design reads', '這份設計讀的東西'));
  picker = document.createElement('input');
  picker.type = 'file';
  picker.hidden = true;
  picker.id = 'ftreeFile';
  document.body.appendChild(picker);
  picker.addEventListener('change', picked);
  picker.addEventListener('cancel', () => {
    picking = false;
    renderTree();
  });

  box.addEventListener('click', e => {
    const t = e.target as Element;
    const a = t.closest<HTMLElement>('[data-act]');
    if (a) return act(a);
    if (t.closest('.fmenu,.frename')) return;
    if (t.closest('[data-no]')) {
      asking = null;
      return renderTree();
    }
    if (t.closest('[data-yes]')) {
      const path = asking!;
      asking = null;
      renderTree();
      return void change('DELETE', { path }, r => toast(Tf('{f}/ moved to the trash: {t}', '{f}/ 已移到垃圾桶：{t}', { f: basename(path), t: r.trash ?? '' })));
    }
    const fm = t.closest<HTMLElement>('[data-fm]');
    const was = menu;
    menu = null;
    moving = false;
    if (fm) {
      menu = was === fm.dataset.fm ? null : fm.dataset.fm!;
      menuByKey = e.detail === 0 && !!menu;
      return renderTree();
    }
    if (t.closest('.fadd')) return pick(undefined);
    const head = t.closest<HTMLElement>('[data-dir]');
    if (head) {
      const id = head.dataset.dir!;
      if (asking || renaming) return renderTree();
      if (id.startsWith('refs/')) setOpen(`-${id}`, isOpen(id));
      else setOpen(id, !opened().has(id));
      return renderTree();
    }
    const n = t.closest<HTMLElement>('[data-node]');
    const lk = n ? refOf(n.dataset.node!) : undefined;
    if (lk && linkOnly(lk)) return void window.open(lk.url, '_blank', 'noopener');
    if (n) return hooks.show(n.dataset.node === 'design' ? null : n.dataset.node!);
    if (was) renderTree();
  });
  box.addEventListener('keydown', e => {
    const t = e.target as HTMLElement;
    if (t.classList.contains('frename')) {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        rename(t as HTMLInputElement);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        renaming = null;
        renderTree();
      }
      return;
    }
    if (e.key === 'Escape' && menu) {
      e.stopPropagation();
      menu = null;
      return renderTree();
    }
    if ((e.key === 'Enter' || e.key === ' ') && t.matches('[role="treeitem"],[data-fm]')) {
      e.preventDefault();
      t.click();
    }
  });
  box.addEventListener('focusout', e => {
    const t = e.target as HTMLElement;
    if (t.classList.contains('frename') && renaming) rename(t as HTMLInputElement);
  });
  document.addEventListener('click', e => {
    // The tree may have been drawn again under the click: where it was, not where it is now.
    if (menu && box && !e.composedPath().includes(box)) {
      menu = null;
      moving = false;
      renderTree();
    }
  });

  // Files dropped on the tree are added to the design, never imported.
  box.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = 'copy';
    setDrag({ into: folderAt(e.target), what: dragWhat(e.dataTransfer!) });
  });
  box.addEventListener('dragleave', e => {
    if (!box!.contains(e.relatedTarget as globalThis.Node | null)) setDrag(null);
  });
  box.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const into = folderAt(e.target);
    setDrag(null);
    void dropped(e.dataTransfer!).then(items => upload(items, into));
  });
  matchMedia('(max-width: 860px)').addEventListener('change', placeTree);
  addEventListener('scroll', placeMenu, true);
  addEventListener('resize', placeMenu);
}
