// A node of the tree shown read-only in the middle: a reference page's saved version (GET api/refs/view) or one
// of the design's files (GET api/files/view), as Markdown under a bar that says where it came from; a file that
// cannot be shown as text has its size and a Download link instead.

import { looseHeading } from '../src/parse/heading.ts';
import { withoutMarkers } from '../src/parse/comments.ts';
import { fileNode, refName, refOf } from './file-tree.ts';
import { T, Tf } from './i18n.ts';
import { blockHTML, codeHTML, inlineHTML } from './markdown.ts';
import { ago, api, isPull, issueState } from './state.ts';
import { reread } from './refs-modal.ts';
import { esc } from './util.ts';

/** The last node read, by a key that changes with what it shows. */
let cache: { key: string; html: string } | null = null;
let reading: string | null = null;
/** A read that failed: shown once, then read again the next time. */
let failed: { key: string; html: string } | null = null;

const keyOf = (id: string) => (id.startsWith('ref:') ? `${id}|${refOf(id)?.seen?.version ?? ''}` : id);

/** Markdown as Document draws it: the first `#` heading as the title, the rest as headings, paragraphs and code; marker comments are not shown. */
export function mdHTML(md: string): string {
  const lines = withoutMarkers(md.replace(/\r\n?/g, '\n')).split('\n');
  let out = '';
  let para: string[] = [];
  let title = false;
  const flush = () => {
    const t = para.join('\n').trim();
    if (t) out += `<div class="pp">${blockHTML(t)}</div>`;
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})/.exec(l);
    if (fence) {
      flush();
      const from = i;
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++);
      out += codeHTML(lines.slice(from, i + 1).join('\n'), false);
      continue;
    }
    const h = looseHeading(l);
    if (h) {
      flush();
      const tag = h.marks.length === 1 && !title ? 'h1' : h.marks.length <= 2 ? 'h2' : 'h3';
      if (tag === 'h1') title = true;
      out += `<${tag}>${inlineHTML(h.text)}</${tag}>`;
    } else if (!l.trim()) flush();
    else para.push(l);
  }
  flush();
  return out;
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function date(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

const bar = (text: string, button = '') => `<div class="ro-bar"><span>${esc(text)}</span><span class="sp" style="flex:1"></span>${button}</div>`;
const page = (inner: string) => `<article class="doc">${inner}</article>`;

async function read(id: string): Promise<string> {
  if (id.startsWith('ref:') && refOf(id)?.kind === 'issue') {
    const url = id.slice(4);
    const acts = `<button class="btn sm" data-ro-reread="${esc(url)}">${esc(T('Read again', '重新讀取'))}</button><button class="btn sm" data-ro-open="${esc(url)}">${esc(T('Open on GitHub', '在 GitHub 打開'))}</button>`;
    if (!refOf(id)?.seen) return page(bar(T('Read-only · not read with gh yet', '唯讀 · 還沒用 gh 讀進來'), acts));
    const r = await api<{ md: string; at?: string }>('GET', `api/refs/view?url=${encodeURIComponent(url)}`);
    return page(bar(Tf('Read-only · a snapshot read with gh · changed {t}', '唯讀 · 用 gh 讀進來的快照 · {t}更新', { t: r.at ? ago(r.at) : '' }), acts) + mdHTML(r.md));
  }
  if (id.startsWith('ref:')) {
    const url = id.slice(4);
    const open = `<button class="btn sm" data-ro-open="${esc(url)}">${esc(T('Open in Confluence', '在 Confluence 打開'))}</button>`;
    if (!refOf(id)?.seen) return page(bar(T('Read-only · not read from Confluence yet', '唯讀 · 還沒從 Confluence 讀進來'), open));
    const r = await api<{ md: string; version: number }>('GET', `api/refs/view?url=${encodeURIComponent(url)}`);
    return page(bar(Tf('Read-only · read from Confluence, v{v}', '唯讀 · 從 Confluence 讀進來的 v{v}', { v: r.version }), open) + mdHTML(r.md));
  }
  const path = id.slice(5);
  const name = path.slice(path.lastIndexOf('/') + 1);
  const r = await api<{ kind: 'text'; md: string } | { kind: 'binary'; size: number }>('GET', `api/files/view?path=${encodeURIComponent(path)}`);
  if (r.kind === 'binary') {
    const dl = `<a class="btn sm" href="api/files/raw?path=${encodeURIComponent(path)}" download="${esc(name)}">${esc(T('Download', '下載'))}</a>`;
    return page(bar(`${name} · ${size(r.size)}`, dl) + `<p class="muted">${esc(T('This file cannot be shown as text.', '這個檔案不能以文字顯示。'))}</p>`);
  }
  const added = fileNode(path)?.added;
  const when = added ? date(added) : '';
  return page(bar(when ? Tf('Read-only · {f} · added {d}', '唯讀 · {f} · {d} 加入', { f: name, d: when }) : Tf('Read-only · {f}', '唯讀 · {f}', { f: name })) + mdHTML(r.md));
}

/** The node's page: as last read, or "Reading…" while it is read, then `redraw` puts it up. */
export function nodeHTML(id: string, redraw: () => void): string {
  const key = keyOf(id);
  if (cache?.key === key) return cache.html;
  if (failed?.key === key) {
    const html = failed.html;
    failed = null;
    return html;
  }
  if (reading !== key) {
    reading = key;
    void read(id).then(
      html => {
        if (reading !== key) return;
        reading = null;
        cache = { key, html };
        redraw();
      },
      (e: unknown) => {
        if (reading !== key) return;
        reading = null;
        failed = { key, html: page(bar(Tf('Could not read it: {m}', '讀不到：{m}', { m: (e as Error).message }))) };
        redraw();
      },
    );
  }
  return page(`<p class="muted">${esc(T('Reading…', '讀取中…'))}</p>`);
}

/** The view's head: what the node is, and where from. */
export function nodeHead(id: string): { title: string; sub: string } {
  const p = refOf(id);
  if (p?.kind === 'issue') return { title: isPull(p.url) ? 'PR' : 'Issue', sub: `${refName(p)}${p.issue ? ` · ${issueState(p.issue.state)}` : ''}` };
  if (p) return { title: p.role === 'prd' ? 'PRD' : p.role === 'design' ? 'Design' : T('Page', '頁面'), sub: `${refName(p)}${p.seen ? ` · Confluence v${p.seen.version}` : ''}` };
  return { title: T('File', '檔案'), sub: `files/${id.slice(5)}` };
}

/** The files changed: a file shown is read again. */
export function forgetFiles(): void {
  if (cache?.key.startsWith('file:')) cache = null;
  if (reading?.startsWith('file:')) reading = null;
}

/** "Open in Confluence" (or on GitHub) and an issue's "Read again" on the bar. */
export function initFileView(): void {
  document.addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-ro-open]');
    if (b) window.open(b.dataset.roOpen, '_blank', 'noopener');
    const r = (e.target as Element).closest<HTMLElement>('[data-ro-reread]');
    if (r) void reread(r.dataset.roReread!);
  });
}
