// The home page, at /: every design in the designs folder, New, Import and Delete. Each design
// opens at d/<name>/. The server owns every write; the page asks it and goes on to the
// design it made.

import { getLang, T, Tf } from './i18n.ts';
import { langMenu, pickLang, wireLang } from './lang.ts';
import { initTheme, themeButton, toggleTheme } from './theme.ts';
import { $, esc, store } from './util.ts';

interface DesignSummary {
  name: string;
  title: string;
  version: number;
  updated: string;
  openComments: number;
  error?: string;
}
interface Listing {
  home: string;
  pageLang: string | null;
  designs: DesignSummary[];
}

const NOTE_KEY = 'sf-home-note';
const pad = (n: number) => String(n).padStart(2, '0');
/** Local time, minute precision, as the history shows it. */
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const designUrl = (name: string) => `d/${encodeURIComponent(name)}/`;

async function send<T>(path: string, body: BodyInit, json: boolean): Promise<T & { error?: string }> {
  const r = await fetch(path, { method: 'POST', headers: json ? { 'content-type': 'application/json' } : {}, body });
  const text = await r.text();
  const j = (text ? JSON.parse(text) : {}) as T & { error?: string };
  if (!r.ok) throw Object.assign(new Error(j.error ?? String(r.status)), { status: r.status });
  return j;
}

/** What went wrong, in the page's language where the page knows the case. */
function whyNot(e: unknown, name: string): string {
  const status = (e as { status?: number }).status;
  if (status === 409) {
    return name
      ? Tf('"{name}" is taken: a design or a folder is already called that.', '「{name}」已被用掉：已經有同名的設計或資料夾。', { name })
      : T('That name was taken while importing. Try again.', '名稱剛好被占用，請再試一次。');
  }
  if (status === 400 && /not a design name/.test((e as Error).message)) {
    return T('Use letters, digits, "-", "_" and ".", and do not start with ".".', '名稱只能用文字、數字、「-」、「_」和「.」，不能以「.」開頭。');
  }
  if (status === 400 && /^the repo path must be absolute/.test((e as Error).message)) {
    return T('Write the repo path in full, starting with "/".', '倉庫路徑請寫完整路徑，以「/」開頭。');
  }
  if (status === 400 && /^the repo has no branch (\S+) with a commit/.test((e as Error).message)) {
    const branch = /^the repo has no branch (\S+) with a commit/.exec((e as Error).message)![1]!;
    return Tf('The repo has no branch "{branch}".', '這個倉庫沒有「{branch}」分支。', { branch });
  }
  if (status === 400 && /has no branch checked out/.test((e as Error).message)) {
    return T('No branch is checked out there: say which branch to read.', '那裡沒有檢出任何分支：請填要參考的分支。');
  }
  if (status === 400 && /^the repo path is not a git work tree/.test((e as Error).message)) {
    return Tf('"{path}" is not a git work tree.', '「{path}」不是 git 工作目錄。', { path: (e as Error).message.replace(/^[^:]*: /, '') });
  }
  return (e as Error).message;
}

const TRASH_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function row(d: DesignSummary): string {
  const del = `<button class="hm-del" type="button" data-del title="${esc(T('Delete', '刪除'))}" aria-label="${esc(Tf('Delete {name}', '刪除 {name}', { name: d.name }))}">${TRASH_ICON}</button>`;
  const ask = `<div class="hm-confirm" hidden><span>${esc(Tf('Delete "{title}"? Its folder is moved to {trash}, where it can be found again.', '刪除「{title}」？資料夾會移到 {trash}，之後還找得到。', { title: d.error ? d.name : d.title, trash: `${trashDir}/` }))}</span><span class="hm-err" role="alert"></span><button class="btn sm" type="button" data-no>${esc(T('Cancel', '取消'))}</button><button class="btn sm danger" type="button" data-yes>${esc(T('Delete', '刪除'))}</button></div>`;
  if (d.error) {
    return `<li class="hm-item" data-name="${esc(d.name)}"><span class="hm-row bad"><span class="hm-main"><span class="hm-title">${esc(d.name)}</span><span class="hm-meta mono">${esc(d.error)}</span></span><span class="hm-tag bad">${esc(T('Cannot read', '讀不了'))}</span></span>${del}${ask}</li>`;
  }
  const open = d.openComments
    ? `<span class="hm-tag open">${esc(Tf('{n} open', '{n} 則待處理', { n: d.openComments }))}</span>`
    : `<span class="hm-tag">${esc(T('No open comments', '沒有待處理'))}</span>`;
  return `<li class="hm-item" data-name="${esc(d.name)}"><a class="hm-row" href="${esc(designUrl(d.name))}"><span class="hm-main"><span class="hm-title">${esc(d.title)}</span><span class="hm-meta mono">${esc(d.name)} · v${d.version} · ${esc(when(d.updated))}</span></span>${open}</a>${del}${ask}</li>`;
}

/** The trash folder, as the page says it: `<home>/.trash`. */
let trashDir = '.trash';

/** Why a delete was refused, in the page's language where the page knows the case. */
function whyNotDeleted(e: unknown): string {
  const m = (e as Error).message;
  if (/agent is working on it/.test(m)) return T('An agent is working on it: wait for the round to end, then delete it.', 'agent 正在處理這份設計：等這一輪結束再刪。');
  const open = /is open in another Specfit \(([^)]*)\)/.exec(m);
  if (open) return Tf('Another Specfit has it open ({at}): delete it there, or stop that one first.', '另一個 Specfit 開著它（{at}）：到那邊刪，或先關掉那個。', { at: open[1]! });
  return m;
}

/** Delete on each row: asked on the row itself, then the design is moved to the trash folder. */
function wireDelete(): void {
  const list = document.getElementById('list');
  if (!list) return;
  list.addEventListener('click', async e => {
    const t = e.target as Element;
    const li = t.closest<HTMLElement>('.hm-item');
    if (!li) return;
    const ask = $<HTMLElement>('.hm-confirm', li);
    if (t.closest('[data-del]')) {
      const show = ask.hidden;
      for (const other of list.querySelectorAll<HTMLElement>('.hm-confirm')) other.hidden = true;
      ask.hidden = !show;
      if (!ask.hidden) $<HTMLButtonElement>('[data-no]', ask).focus();
      return;
    }
    if (t.closest('[data-no]')) {
      ask.hidden = true;
      $('.hm-err', ask).textContent = '';
      return;
    }
    const yes = t.closest<HTMLButtonElement>('[data-yes]');
    if (!yes) return;
    const name = li.dataset.name!;
    yes.disabled = true;
    try {
      const r = await send<{ trash: string }>('api/designs/trash', JSON.stringify({ name }), true);
      li.remove();
      const done = $('#delDone');
      done.textContent = Tf('Deleted {name}: moved to {trash}', '已刪除 {name}：移到 {trash}', { name, trash: r.trash });
      done.hidden = false;
      if (!list.children.length) list.outerHTML = emptyHTML();
    } catch (err) {
      $('.hm-err', ask).textContent = whyNotDeleted(err);
      yes.disabled = false;
    }
  });
}

const emptyHTML = () => `<div class="hm-empty">${esc(T('No designs yet. Start one with New, or bring a document in with Import.', '還沒有設計。用「新增」開一份，或用「匯入」帶一份文件進來。'))}</div>`;

function render(root: HTMLElement, l: Listing): void {
  trashDir = `${l.home.replace(/\/$/, '')}/.trash`;
  const note = store.get(NOTE_KEY) !== 'off';
  root.innerHTML = `<header class="top">
  <div class="brand"><a class="wordmark" href="./"><span class="logo" aria-hidden="true"></span>Specfit</a></div>
  <div class="status"></div>
  <div class="actions">${langMenu(getLang())}${themeButton(esc(T('Light or dark', '切換深淺色')))}</div>
</header>
<main class="hm">
  <div class="hm-head">
    <h1>${esc(T('Designs', '設計'))}</h1>
    <div class="hm-acts">
      <button class="btn primary" id="btnNew">${esc(T('New', '新增'))}</button>
      <button class="btn" id="btnImport">${esc(T('Import', '匯入'))}</button>
    </div>
  </div>
  <div class="strip hm-note" id="note" role="note"${note ? '' : ' hidden'}>
    <span>${esc(Tf('Your designs are in {home}. Nothing backs this folder up.', '設計都放在 {home}，這個資料夾沒有備份。', { home: l.home }))}</span>
    <button class="btn sm" id="noteX" aria-label="${esc(T('Dismiss', '關閉'))}">✕</button>
  </div>
  <form class="hm-form" id="newForm" hidden>
    <label class="hm-label" for="newName">${esc(T('Name of the new design', '新設計的名稱'))}</label>
    <div class="hm-line"><input id="newName" class="hm-in mono" autocomplete="off" spellcheck="false" placeholder="coffee"><button class="btn primary" type="submit">${esc(T('Create', '建立'))}</button><button class="btn" type="button" data-cancel>${esc(T('Cancel', '取消'))}</button></div>
    <div class="hm-err" id="newErr" role="alert"></div>
  </form>
  <section class="hm-imp" id="impSec" hidden>
  <h2>${esc(T('Import', 'Import / 匯入'))}</h2>
  <form class="hm-form" id="impForm">
    <div class="hm-label">${esc(T('This document is', '這份文件是？'))}</div>
    <div class="hm-seg" id="impKind" role="radiogroup">
      <button type="button" role="radio" data-kind="prd" aria-checked="true" class="on"><b>PRD</b><span>${esc(T('Requirements, with nothing built yet. Pick your part first, then the design is written', '需求，還沒有實作。先選你負責的範圍，再產生 design'))}</span></button>
      <button type="button" role="radio" data-kind="design" aria-checked="false"><b>Design spec</b><span>${esc(T('A design that says how it is built: import it and go on from there', '已經有實作設計，直接匯入接著改'))}</span></button>
    </div>
    <label class="hm-label" for="impUrl">${esc(T('Address of a Confluence page', 'Confluence 頁面網址'))}</label>
    <input id="impUrl" class="hm-in" type="url" autocomplete="off" spellcheck="false" placeholder="https://<site>.atlassian.net/wiki/spaces/…/pages/…">
    <div class="hm-tip">${esc(T('With the Confluence page open, copy the address bar and paste it here. A public page is read directly; one that needs a login is read in your Chrome.', '開著 Confluence 頁面，複製網址列貼上。公開頁面直接讀；需要登入的頁面會用你的 Chrome 讀。'))}</div>
    <div class="hm-tip">${esc(T('A page exported from Specfit comes back as its design, whichever you pick above.', '從 Specfit 匯出的頁面會直接還原成它的 design，上面選哪個都一樣。'))}</div>
    <div class="hm-drop" id="impDrop" role="button" tabindex="0">${esc(T('Or drop a file here (.md / .html)', '或拖一個檔案進來（.md / .html）'))}</div>
    <input id="impFile" type="file" accept=".md,.markdown,.txt,.html,.htm" hidden>
    <div class="hm-label">${esc(T('Repos to read (any number)', '要參考的倉庫（可多個）'))}</div>
    <div id="impRepos">${repoRow(true)}</div>
    <button type="button" class="hm-more" id="impMore">${esc(T('+ Another repo', '+ Another repo / 再加一個'))}</button>
    <div class="hm-tip" id="impWait" role="status" hidden></div>
    <div class="hm-err" id="impErr" role="alert"></div>
    <div class="hm-foot"><span class="hm-tip">${esc(T("A PRD's address is kept as a reference.", 'PRD 網址會自動存成 reference。'))}</span><button class="btn primary" type="submit">${esc(T('Import', 'Import / 匯入'))}</button></div>
  </form>
  </section>
  <div class="hm-tip hm-done" id="delDone" role="status" hidden></div>
  ${l.designs.length ? `<ul class="hm-list" id="list">${l.designs.map(row).join('')}</ul>` : emptyHTML()}
</main>`;
}

/** One repo row: the path of a git work tree and a branch (the checked-out one when empty). The first keeps the ids. */
function repoRow(first = false): string {
  return `<div class="hm-repo"><input${first ? ' id="impRepo"' : ''} class="hm-in" data-repo autocomplete="off" spellcheck="false" placeholder="${esc(T('/path/to/repo', '/path/to/repo'))}" aria-label="${esc(T('Repo path', '倉庫路徑'))}"><input${first ? ' id="impBranch"' : ''} class="hm-in" data-branch autocomplete="off" spellcheck="false" placeholder="${esc(T('branch', '分支'))}" aria-label="${esc(T('Branch', '分支'))}"></div>`;
}

/** The file dropped on, or chosen through, the drop area. */
let picked: File | null = null;

function wire(): void {
  const form = (id: string) => $<HTMLFormElement>(`#${id}`);
  const show = (which: 'newForm' | 'impForm' | null) => {
    form('newForm').hidden = which !== 'newForm';
    $('#impSec').hidden = which !== 'impForm';
    if (which) $<HTMLInputElement>(which === 'newForm' ? '#newName' : '#impUrl').focus();
  };
  $('#btnNew').onclick = () => show('newForm');
  $('#btnImport').onclick = () => show($('#impSec').hidden ? 'impForm' : null);
  $('#impKind').onclick = e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-kind]');
    if (!b) return;
    for (const x of $('#impKind').querySelectorAll<HTMLElement>('[data-kind]')) {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-checked', String(x === b));
    }
  };
  $('#impMore').onclick = () => {
    $('#impRepos').insertAdjacentHTML('beforeend', repoRow());
    $<HTMLInputElement>('#impRepos .hm-repo:last-child [data-repo]').focus();
  };
  const drop = $('#impDrop');
  const file = $<HTMLInputElement>('#impFile');
  const pick = (f: File | null) => {
    picked = f;
    drop.classList.toggle('has', !!f);
    drop.textContent = f ? Tf('{file} · drop another to change it', '{file} · 再拖一個可以換掉', { file: f.name }) : T('Or drop a file here (.md / .html)', '或拖一個檔案進來（.md / .html）');
  };
  drop.onclick = () => file.click();
  drop.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      file.click();
    }
  };
  file.onchange = () => pick(file.files?.[0] ?? null);
  drop.ondragover = e => {
    e.preventDefault();
    drop.classList.add('over');
  };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) pick(f);
  };
  document.querySelectorAll<HTMLElement>('[data-cancel]').forEach(b => (b.onclick = () => show(null)));
  $('#noteX').onclick = () => {
    store.set(NOTE_KEY, 'off');
    $('#note').hidden = true;
  };
  $('#btnTheme').onclick = toggleTheme;
  wireLang();

  const busy = (f: HTMLFormElement, on: boolean) => f.querySelectorAll('button,input').forEach(e => ((e as HTMLButtonElement).disabled = on));

  form('newForm').onsubmit = async ev => {
    ev.preventDefault();
    const name = $<HTMLInputElement>('#newName').value.trim().normalize('NFC');
    $('#newErr').textContent = '';
    busy(form('newForm'), true);
    try {
      const r = await send<{ name: string }>('api/designs', JSON.stringify({ name }), true);
      location.href = designUrl(r.name);
    } catch (e) {
      $('#newErr').textContent = whyNot(e, name);
      busy(form('newForm'), false);
      $('#newName').focus();
    }
  };

  form('impForm').onsubmit = async ev => {
    ev.preventDefault();
    const file = picked ?? $<HTMLInputElement>('#impFile').files?.[0];
    const address = $<HTMLInputElement>('#impUrl').value.trim();
    const kind = $('#impKind .on')?.dataset.kind === 'design' ? 'design' : 'prd';
    $('#impErr').textContent = '';
    if (!file && !address) {
      $('#impErr').textContent = T('Paste the address of a Confluence page, or drop a document.', '貼上 Confluence 頁面的網址，或拖一份文件進來。');
      return;
    }
    if (file && address) {
      $('#impErr').textContent = T('A document or an address, not both.', '文件和網址只能擇一。');
      return;
    }
    const body = new FormData();
    if (file) body.set('file', file);
    else body.set('address', address);
    body.set('kind', kind);
    for (const row of document.querySelectorAll<HTMLElement>('#impRepos .hm-repo')) {
      const repo = $<HTMLInputElement>('[data-repo]', row).value.trim();
      if (!repo) continue;
      body.append('repo', repo);
      body.append('branch', $<HTMLInputElement>('[data-branch]', row).value.trim());
    }
    busy(form('impForm'), true);
    $('#impWait').hidden = !address;
    if (address) $('#impWait').textContent = T('Reading the page… a page behind a login opens in your Chrome for a moment.', '讀取頁面中…需要登入的頁面會在你的 Chrome 開一下分頁。');
    try {
      const r = await send<{ name: string }>('api/designs/import', body, false);
      // The design opens on its import: the converted text now, the agent's blocks as they come.
      location.href = designUrl(r.name);
    } catch (e) {
      $('#impWait').hidden = true;
      $('#impErr').textContent = whyNot(e, '');
      busy(form('impForm'), false);
    }
  };
}

async function boot(): Promise<void> {
  initTheme();
  const root = $('#home');
  let l: Listing;
  try {
    const r = await fetch('api/designs');
    const j = (await r.json().catch(() => ({}))) as Listing & { error?: string };
    if (!r.ok) throw new Error(j.error ?? `${r.status}`);
    l = j;
  } catch (e) {
    root.innerHTML = `<div class="empty-view"><b>Specfit</b>${esc((e as Error).message)}</div>`;
    return;
  }
  pickLang(l.pageLang);
  document.title = 'Specfit';
  render(root, l);
  wire();
  wireDelete();
}

void boot();
