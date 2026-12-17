// The home page, at /: every design in the designs folder, New and Import. Each design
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

function row(d: DesignSummary): string {
  if (d.error) {
    return `<li class="hm-row bad"><span class="hm-main"><span class="hm-title">${esc(d.name)}</span><span class="hm-meta mono">${esc(d.error)}</span></span><span class="hm-tag bad">${esc(T('Cannot read', '讀不了'))}</span></li>`;
  }
  const open = d.openComments
    ? `<span class="hm-tag open">${esc(Tf('{n} open', '{n} 則待處理', { n: d.openComments }))}</span>`
    : `<span class="hm-tag">${esc(T('No open comments', '沒有待處理'))}</span>`;
  return `<li><a class="hm-row" href="${esc(designUrl(d.name))}"><span class="hm-main"><span class="hm-title">${esc(d.title)}</span><span class="hm-meta mono">${esc(d.name)} · v${d.version} · ${esc(when(d.updated))}</span></span>${open}</a></li>`;
}

function render(root: HTMLElement, l: Listing): void {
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
  <form class="hm-form" id="impForm" hidden>
    <label class="hm-label" for="impFile">${esc(T('A .md or .html document', '一份 .md 或 .html 文件'))}</label>
    <div class="hm-line"><input id="impFile" class="hm-in" type="file" accept=".md,.markdown,.txt,.html,.htm"></div>
    <label class="hm-label" for="impUrl">${esc(T('Or the address of a Confluence page', '或一個 Confluence 頁面的網址'))}</label>
    <div class="hm-line"><input id="impUrl" class="hm-in mono" type="url" autocomplete="off" spellcheck="false" placeholder="https://<site>.atlassian.net/wiki/spaces/…/pages/…"></div>
    <div class="hm-tip">${esc(T('Copy it from the page in your browser. A page that needs a login is read in your Chrome, where you are logged in to Confluence: about 20 to 40 seconds. Only that page, not the pages under it; its pictures are not imported, only their names and links.', '在瀏覽器打開那一頁，複製網址貼上。需要登入的頁面會用你已登入 Confluence 的 Chrome 讀取，約 20 到 40 秒。只匯入這一頁，不含底下的子頁；頁面裡的圖片不會帶進來，只留名稱和連結。'))}</div>
    <label class="hm-label" for="impName">${esc(T('Name (optional: the document’s first heading by default)', '名稱（可不填，預設用文件的第一個標題）'))}</label>
    <div class="hm-line"><input id="impName" class="hm-in mono" autocomplete="off" spellcheck="false"></div>
    <label class="hm-label" for="impRepo">${esc(T('Repo to read (optional): the full path of a git work tree. Only read, never changed.', '要參考的倉庫（可不填）：git 工作目錄的完整路徑。只讀取，不會改動。'))}</label>
    <div class="hm-line"><input id="impRepo" class="hm-in mono" autocomplete="off" spellcheck="false" placeholder="/Users/me/app"></div>
    <label class="hm-label" for="impBranch">${esc(T('Branch (optional: the one checked out by default)', '分支（可不填，預設用目前檢出的分支）'))}</label>
    <div class="hm-line"><input id="impBranch" class="hm-in mono" autocomplete="off" spellcheck="false" placeholder="main"><button class="btn primary" type="submit">${esc(T('Import', '匯入'))}</button><button class="btn" type="button" data-cancel>${esc(T('Cancel', '取消'))}</button></div>
    <div class="hm-tip" id="impWait" role="status" hidden></div>
    <div class="hm-err" id="impErr" role="alert"></div>
  </form>
  ${
    l.designs.length
      ? `<ul class="hm-list" id="list">${l.designs.map(row).join('')}</ul>`
      : `<div class="hm-empty">${esc(T('No designs yet. Start one with New, or bring a document in with Import.', '還沒有設計。用「新增」開一份，或用「匯入」帶一份文件進來。'))}</div>`
  }
</main>`;
}

function wire(): void {
  const form = (id: string) => $<HTMLFormElement>(`#${id}`);
  const show = (which: 'newForm' | 'impForm' | null) => {
    for (const id of ['newForm', 'impForm']) form(id).hidden = id !== which;
    if (which) $<HTMLInputElement>(which === 'newForm' ? '#newName' : '#impFile').focus();
  };
  $('#btnNew').onclick = () => show('newForm');
  $('#btnImport').onclick = () => show('impForm');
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
    const file = $<HTMLInputElement>('#impFile').files?.[0];
    const address = $<HTMLInputElement>('#impUrl').value.trim();
    const name = $<HTMLInputElement>('#impName').value.trim().normalize('NFC');
    $('#impErr').textContent = '';
    if (!file && !address) {
      $('#impErr').textContent = T('Choose a document, or paste the address of a Confluence page.', '先選一份文件，或貼上 Confluence 頁面的網址。');
      return;
    }
    if (file && address) {
      $('#impErr').textContent = T('A document or an address, not both.', '文件和網址只能擇一。');
      return;
    }
    const body = new FormData();
    if (file) body.set('file', file);
    else body.set('address', address);
    if (name) body.set('name', name);
    const repo = $<HTMLInputElement>('#impRepo').value.trim();
    if (repo) body.set('repo', repo);
    const branch = $<HTMLInputElement>('#impBranch').value.trim();
    if (branch) body.set('branch', branch);
    busy(form('impForm'), true);
    $('#impWait').hidden = !address;
    if (address) $('#impWait').textContent = T('Reading the page… a page behind a login opens in your Chrome for a moment.', '讀取頁面中…需要登入的頁面會在你的 Chrome 開一下分頁。');
    try {
      const r = await send<{ name: string }>('api/designs/import', body, false);
      // The design opens on its import: the converted text now, the agent's blocks as they come.
      location.href = designUrl(r.name);
    } catch (e) {
      $('#impWait').hidden = true;
      $('#impErr').textContent = whyNot(e, name);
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
}

void boot();
