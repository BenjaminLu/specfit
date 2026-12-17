// The References modal: the pages a design comes from (PRDs marked), Figma files and repos.
// It reads and writes POST/PATCH/DELETE api/refs; the server mirrors the list into design.md's
// References section. It sits in #modalRoot with the id `scrim`, so Escape and a click outside
// close it as they close Export.

import { closePopover } from './comment-mode.ts';
import { T } from './i18n.ts';
import { api, S, type DocView } from './state.ts';
import { $, esc, toast } from './util.ts';

type Page = DocView['refs']['pages'][number];

const tag = (p: Page) =>
  p.kind === 'figma'
    ? '<span class="rf-tag fig">Figma</span>'
    : `<button class="rf-tag${p.prd ? ' prd' : ''}" data-prd="${esc(p.url)}" title="${esc(p.prd ? T('A PRD: click to make it a plain page', 'PRD：點一下改成一般頁面') : T('A page: click to mark it as a PRD', '一般頁面：點一下標成 PRD'))}">${p.prd ? 'PRD' : T('page', '頁面')}</button>`;

const pagesHTML = (d: DocView) =>
  d.refs.pages
    .map(p => `<div class="rf-ref">${tag(p)}<span class="rf-u" title="${esc(p.url)}">${esc(p.url)}</span><button class="rf-x" data-del="${esc(p.url)}" aria-label="${esc(T('Remove', '移除'))}">✕</button></div>`)
    .join('');
const reposHTML = (d: DocView) =>
  d.refs.repos
    .map(r => `<div class="rf-ref"><span class="rf-tag">repo</span><span class="rf-u">${esc(r.folder)} @ ${esc(r.branch)}</span><button class="rf-x" data-repo="${esc(r.folder)}" data-branch="${esc(r.branch)}" aria-label="${esc(T('Remove', '移除'))}">✕</button></div>`)
    .join('') || `<div class="rf-none">${esc(T('No repo. Link one when you import, or with: specfit link <path>', '沒有倉庫。匯入時可以加，或用 specfit link <路徑>'))}</div>`;

function body(d: DocView): string {
  return `<h3>${T('References', 'References / 參考資料')}</h3>
<div class="rf-sub">${esc(T("These are listed in design.md's References section, and are what the agent reads when it writes the design.", '這些會列在 design.md 的 References 段落，也是 agent 生成時讀的來源。'))}</div>
<h4>Pages</h4><div id="rfPages">${pagesHTML(d)}</div>
<form class="rf-add" id="rfAdd"><input type="url" id="rfUrl" required placeholder="${esc(T('Paste a Confluence or Figma address', '貼上 Confluence 或 Figma 網址'))}"><button class="btn sm" type="submit">Add</button></form>
<label class="rf-prd"><input type="checkbox" id="rfPrd"${d.refs.pages.some(p => p.prd) ? ' checked' : ''}> ${esc(T('This is a PRD', '這是 PRD'))}</label>
<h4>Repos</h4><div id="rfRepos">${reposHTML(d)}</div>
<div class="rf-foot"><span class="rf-note">${esc(T('A Figma address is kept as a link; its content is not read.', 'Figma 只存連結，不讀內容。'))}</span><button class="btn" id="rfDone">Done</button></div>`;
}

/** Only the lists: what the captain is typing stays. */
function lists(d: DocView): void {
  if (!$('#rfModal')) return;
  $('#rfPages').innerHTML = pagesHTML(d);
  $('#rfRepos').innerHTML = reposHTML(d);
}

let busy = false;
async function edit(method: string, b: Record<string, unknown>): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const r = await api<{ refs: DocView['refs'] }>(method, 'api/refs', b);
    if (S.data) {
      S.data.refs = r.refs;
      lists(S.data);
    }
    if (method === 'POST' && b.url) ($('#rfUrl') as HTMLInputElement).value = '';
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy = false;
  }
}

function render(d: DocView): void {
  const m = $('#rfModal');
  if (!m) return;
  m.innerHTML = body(d);
  $('#rfDone').onclick = closeRefs;
  ($('#rfAdd') as HTMLFormElement).onsubmit = e => {
    e.preventDefault();
    const url = ($('#rfUrl') as HTMLInputElement).value.trim();
    if (url) void edit('POST', { url, prd: ($('#rfPrd') as HTMLInputElement).checked });
  };
  m.onclick = e => {
    const t = e.target as Element;
    const del = t.closest<HTMLElement>('[data-del]');
    if (del) return void edit('DELETE', { url: del.dataset.del });
    const repo = t.closest<HTMLElement>('[data-repo]');
    if (repo) return void edit('DELETE', { folder: repo.dataset.repo, branch: repo.dataset.branch });
    const prd = t.closest<HTMLElement>('[data-prd]');
    if (prd) return void edit('PATCH', { url: prd.dataset.prd, prd: !prd.classList.contains('prd') });
  };
}

export function openRefs(d: DocView): void {
  closePopover();
  $('#modalRoot').innerHTML = `<div class="scrim" id="scrim"><div class="rf-modal" id="rfModal" role="dialog" aria-modal="true" aria-label="References"></div></div>`;
  $('#scrim').onclick = e => {
    if ((e.target as Element).id === 'scrim') closeRefs();
  };
  render(d);
  // The page's own keys leave a focused field alone, so Escape is caught here.
  $('#rfModal').onkeydown = e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeRefs();
    }
  };
  ($('#rfUrl') as HTMLInputElement).focus();
}

/** The modal shows what the page last heard: a doc event redraws it. */
export function refreshRefs(): void {
  if (S.data) lists(S.data);
}

export function closeRefs(): void {
  $('#modalRoot').innerHTML = '';
}
