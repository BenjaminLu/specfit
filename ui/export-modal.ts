// The export modal, ported from the prototype: a list of files on the left, the
// chosen one on the right with a copy button. For now it offers each block's own
// source (OpenAPI, DBML, Mermaid); the cleaned design.md, the change summary and the
// handoff prompt join the list with the export step.

import { isBlock, type Block } from '../src/model.ts';
import { closePopover } from './comment-mode.ts';
import { T } from './i18n.ts';
import { S, UI } from './state.ts';
import { $, $$, copyText, esc } from './util.ts';

interface Entry {
  id: string;
  fn: string;
  fi: string;
  d: string;
  text: string;
}

const EXT: Record<Block['kind'], [string, string, () => string]> = {
  openapi: ['yaml', 'YML', () => 'OpenAPI 3.1'],
  erd: ['dbml', 'DB', () => T('The ER diagram as DBML', 'ER 的 DBML 原文')],
  flow: ['mmd', 'MMD', () => T('The user flow as Mermaid', '使用者流程的 Mermaid 原文')],
  sequence: ['mmd', 'MMD', () => T('The sequence as Mermaid', 'Sequence 的 Mermaid 原文')],
};

function entries(): Entry[] {
  const blocks = (S.data?.doc.nodes ?? []).filter(isBlock);
  return blocks.map(b => {
    const [ext, fi, d] = EXT[b.kind];
    const base = b.kind === 'openapi' ? 'openapi' : b.kind === 'erd' ? 'schema' : b.kind;
    const many = blocks.filter(x => x.kind === b.kind).length > 1;
    return { id: `${b.kind}:${b.id}`, fn: `${many ? `${base}-${b.id}` : base}.${ext}`, fi, d: d(), text: b.raw };
  });
}

export const exportOpen = () => !!$('#scrim');

export function openExport(): void {
  closePopover();
  UI.verOpen = false;
  const list = entries();
  if (!list.some(x => x.id === UI.exportSel)) UI.exportSel = list[0]?.id ?? '';
  $('#modalRoot').innerHTML = `<div class="scrim" id="scrim"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(T('Export', '匯出'))}"><div class="mlist"><h3>${T('Export', '匯出')}</h3><div class="msub">${esc(
    S.data?.path ?? '',
  )} · v${S.data?.version ?? ''}</div>${list
    .map(x => `<button class="mitem${UI.exportSel === x.id ? ' active' : ''}" data-exp="${esc(x.id)}"><span class="fi">${esc(x.fi)}</span><span><div class="fn">${esc(x.fn)}</div><div class="fd">${esc(x.d)}</div></span></button>`)
    .join('')}<div class="expall-note">${T(
    'The cleaned design.md, the change summary and the handoff prompt arrive with the export step.',
    '乾淨版 design.md、改動摘要和派工 prompt 之後加入這裡。',
  )}</div></div><div class="mview" id="mview"></div></div></div>`;
  renderExportView();
  $('#scrim').addEventListener('click', e => {
    if ((e.target as Element).id === 'scrim') closeExport();
    const it = (e.target as Element).closest<HTMLElement>('[data-exp]');
    if (it) {
      UI.exportSel = it.dataset.exp!;
      renderExportView();
    }
  });
  $('.mitem.active')?.focus({ preventScroll: true });
}

export function closeExport(): void {
  $('#modalRoot').innerHTML = '';
}

function renderExportView(): void {
  const x = entries().find(e => e.id === UI.exportSel);
  $$('.mitem').forEach(b => b.classList.toggle('active', b.dataset.exp === UI.exportSel));
  const mv = $('#mview');
  if (!x) {
    mv.innerHTML = `<div class="mhead"><span class="sp"></span><button class="mclose" id="mClose" aria-label="${esc(T('Close (Esc)', '關閉（Esc）'))}">✕</button></div><div class="mbody"><div class="empty-note">${T('This design has no blocks to export yet.', '這份設計還沒有可以匯出的區塊。')}</div></div>`;
  } else {
    mv.innerHTML = `<div class="mhead"><span class="fn">${esc(x.fn)}</span><span class="muted small">${esc(x.d)}</span><span class="sp"></span><button class="btn" id="copyBtn">${T('Copy', '複製')}</button><button class="mclose" id="mClose" aria-label="${esc(
      T('Close (Esc)', '關閉（Esc）'),
    )}" title="${esc(T('Close (Esc)', '關閉（Esc）'))}">✕</button></div><div class="mbody"><textarea class="exptext" id="expText" readonly spellcheck="false" aria-label="${esc(x.fn)}">${esc(x.text)}</textarea></div>`;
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
  }
  $('#mClose').onclick = closeExport;
}
