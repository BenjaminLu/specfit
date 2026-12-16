// The export modal, ported from the prototype: the files on the left, the chosen one
// on the right with a copy button, and one button that writes them all to
// the design's export/. The handoff prompt, the clean design.md, openapi.yaml,
// schema.dbml and the change summary come from the server (GET api/export/:kind),
// so what is copied here is byte for byte what is written there. Each Mermaid block
// can be copied too, without its `%% @id` lines.

import { cleanMermaid } from '../src/export/clean-mermaid.ts';
import type { Exported, ExportKind } from '../src/export/index.ts';
import { isBlock, type Block } from '../src/model.ts';
import { closePopover } from './comment-mode.ts';
import { T, Tf } from './i18n.ts';
import { api, S, UI } from './state.ts';
import { $, $$, copyText, esc, toast } from './util.ts';

interface Entry {
  id: string;
  fn: string;
  fi: string;
  d: string;
  star?: boolean;
  /** Fetched from the server. */
  kind?: ExportKind;
  /** A block's own text. */
  text?: string;
}

/** Options the captain set in this page session. */
const opt = { delta: false, comments: false };
/** The answers while the modal is open, so switching back does not flash empty. */
const cache = new Map<string, Exported>();
let lastHandoff: number | null = null;

const MMD: Partial<Record<Block['kind'], () => string>> = {
  flow: () => T('The user flow as Mermaid', '使用者流程的 Mermaid 原文'),
  sequence: () => T('The sequence as Mermaid', 'Sequence 的 Mermaid 原文'),
};

function entries(): Entry[] {
  const blocks = (S.data?.doc.nodes ?? []).filter(isBlock);
  const has = (k: Block['kind']) => blocks.some(b => b.kind === k);
  const list: Entry[] = [
    { id: 'handoff', kind: 'handoff', fn: 'handoff.md', fi: '→', star: true, d: T('Handoff prompt: give it to any coding agent', '派工 prompt：交給任何 coding agent') },
    { id: 'design', kind: 'design', fn: 'design.md', fi: 'MD', d: T('Clean: blocks kept, comments and ids removed', '乾淨版：保留區塊，去掉評論與 id') },
  ];
  if (has('openapi')) list.push({ id: 'openapi', kind: 'openapi', fn: 'openapi.yaml', fi: 'YML', d: 'OpenAPI 3.1' });
  if (has('erd')) list.push({ id: 'dbml', kind: 'dbml', fn: 'schema.dbml', fi: 'DB', d: T('The ER diagram as DBML', 'ER 的 DBML 原文') });
  list.push({ id: 'changes', kind: 'changes', fn: 'changes.md', fi: 'Δ', d: T('The last round’s changes, for readers who want only the difference', '改動摘要：給只想看差異的人') });
  for (const b of blocks) {
    const d = MMD[b.kind];
    if (!d) continue;
    const many = blocks.filter(x => x.kind === b.kind).length > 1;
    list.push({ id: `${b.kind}:${b.id}`, fn: `${many ? `${b.kind}-${b.id}` : b.kind}.mmd`, fi: 'MMD', d: d(), text: cleanMermaid(b.raw) });
  }
  return list;
}

const query = (kind: ExportKind) => (kind === 'handoff' && opt.delta ? '?delta=1' : kind === 'design' && opt.comments ? '?comments=1' : '');
const cacheKey = (kind: ExportKind) => kind + query(kind);

/** Where the files go, beside design.md. */
const exportFolder = () => (S.data?.path ?? '').replace(/design\.md$/, 'export/');

export const exportOpen = () => !!$('#scrim');

export function openExport(): void {
  closePopover();
  UI.verOpen = false;
  cache.clear();
  const list = entries();
  if (!list.some(x => x.id === UI.exportSel)) UI.exportSel = list[0]!.id;
  const folder = exportFolder();
  $('#modalRoot').innerHTML = `<div class="scrim" id="scrim"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(T('Export', '匯出'))}"><div class="mlist"><h3>${T('Export', '匯出')}</h3><div class="msub">→ ${esc(folder)}</div>${list
    .map(
      x =>
        `<button class="mitem${x.star ? ' star' : ''}${UI.exportSel === x.id ? ' active' : ''}" data-exp="${esc(x.id)}"><span class="fi">${esc(x.fi)}</span><span><div class="fn">${esc(x.fn)}</div><div class="fd">${esc(x.d)}</div></span></button>`,
    )
    .join('')}<div class="expall"><button class="btn" id="expAll">${esc(Tf('Write all to {dir}', '全部寫入 {dir}', { dir: folder }))}</button><div class="expall-note">${esc(
    T('Writing handoff.md records this version as handed off; “changes only” then counts from it.', '寫入 handoff.md 會把這個版本記為已派工；之後「只匯出改動」從這裡算起。'),
  )}</div></div></div><div class="mview" id="mview"></div></div></div>`;
  void renderExportView();
  $('#scrim').addEventListener('click', e => {
    if ((e.target as Element).id === 'scrim') closeExport();
    const it = (e.target as Element).closest<HTMLElement>('[data-exp]');
    if (it) {
      UI.exportSel = it.dataset.exp!;
      void renderExportView();
    }
  });
  $('#expAll').onclick = writeAll;
  $('.mitem.active')?.focus({ preventScroll: true });
}

export function closeExport(): void {
  $('#modalRoot').innerHTML = '';
}

async function writeAll(): Promise<void> {
  const btn = $<HTMLButtonElement>('#expAll');
  btn.disabled = true;
  try {
    const r = await api<{ paths: string[]; lastHandoff: number | null }>('POST', 'api/export/write', { delta: opt.delta, comments: opt.comments });
    lastHandoff = r.lastHandoff;
    cache.clear();
    toast(Tf('Wrote {n} files to {dir}', '已寫入 {n} 個檔案到 {dir}', { n: r.paths.length, dir: exportFolder() }), 'ok');
    if (exportOpen()) await renderExportView();
  } catch (e) {
    toast(Tf('Not written: {m}', '沒有寫入：{m}', { m: (e as Error).message }));
  } finally {
    if (btn.isConnected) btn.disabled = false;
  }
}

function toggleHTML(x: Entry): string {
  if (x.kind === 'handoff') {
    const none = lastHandoff === null;
    const label = none ? T('Only changes since the last handoff', '只匯出上次派工之後的改動') : Tf('Only changes since the last handoff (v{v})', '只匯出上次派工（v{v}）之後的改動', { v: lastHandoff! });
    const title = none ? T('No handoff written yet: write handoff.md first', '還沒寫過 handoff.md：先寫入一次') : '';
    return `<label class="toggle"${title ? ` title="${esc(title)}"` : ''}><input type="checkbox" id="optT"${opt.delta && !none ? ' checked' : ''}${none ? ' disabled' : ''}><span class="sw"></span>${esc(label)}</label>`;
  }
  if (x.kind === 'design') return `<label class="toggle"><input type="checkbox" id="optT"${opt.comments ? ' checked' : ''}><span class="sw"></span>${esc(T('Keep comments', '保留評論'))}</label>`;
  return '';
}

async function renderExportView(): Promise<void> {
  const x = entries().find(e => e.id === UI.exportSel);
  $$('.mitem').forEach(b => b.classList.toggle('active', b.dataset.exp === UI.exportSel));
  const mv = $('#mview');
  if (!x) return;
  const got = x.kind ? cache.get(cacheKey(x.kind)) : undefined;
  if (got) lastHandoff = got.lastHandoff;
  const fn = got?.file ?? x.fn;
  const text = x.text ?? got?.text;
  mv.innerHTML = `<div class="mhead"><span class="fn" id="expFile">${esc(fn)}</span><span class="muted small">${esc(x.d)}</span><span class="sp"></span>${toggleHTML(x)}<button class="btn" id="copyBtn"${text === undefined ? ' disabled' : ''}>${T('Copy', '複製')}</button><button class="mclose" id="mClose" aria-label="${esc(
    T('Close (Esc)', '關閉（Esc）'),
  )}" title="${esc(T('Close (Esc)', '關閉（Esc）'))}">✕</button></div><div class="mbody"><textarea class="exptext" id="expText" readonly spellcheck="false" aria-label="${esc(fn)}"${text === undefined ? ' aria-busy="true"' : ''}>${esc(text ?? T('Loading…', '載入中…'))}</textarea></div>`;
  $('#mClose').onclick = closeExport;
  const t = $<HTMLInputElement>('#optT');
  if (t) {
    t.onchange = () => {
      if (x.kind === 'handoff') opt.delta = t.checked;
      else opt.comments = t.checked;
      void renderExportView();
    };
  }
  const cb = $('#copyBtn');
  cb.onclick = async () => {
    const ta = $<HTMLTextAreaElement>('#expText');
    if (await copyText(ta.value)) {
      cb.textContent = T('Copied ✓', '已複製 ✓');
      cb.classList.add('on');
      setTimeout(() => {
        if (cb.isConnected) {
          cb.textContent = T('Copy', '複製');
          cb.classList.remove('on');
        }
      }, 1600);
    } else {
      ta.focus({ preventScroll: true });
      ta.select();
      ta.classList.add('sel');
      if (!$('#copyHint')) ta.insertAdjacentHTML('beforebegin', `<div class="copy-hint" id="copyHint">${T('Selected; press ⌘C to copy', '已選取，按 ⌘C 複製')}</div>`);
    }
  };
  if (text !== undefined || !x.kind) return;
  const key = cacheKey(x.kind);
  try {
    cache.set(key, await api<Exported>('GET', `api/export/${x.kind}${query(x.kind)}`));
  } catch (e) {
    if (exportOpen() && UI.exportSel === x.id) $<HTMLTextAreaElement>('#expText').value = Tf('Could not export: {m}', '無法匯出：{m}', { m: (e as Error).message });
    return;
  }
  // Still the one on screen, with the same options: draw it.
  if (exportOpen() && UI.exportSel === x.id && cacheKey(x.kind) === key) await renderExportView();
}
