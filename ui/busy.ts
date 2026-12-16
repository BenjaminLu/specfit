// The page at /d/<name>/ when another Specfit has that design open: says so, with that
// one's address. The server sends the facts as data attributes, over the same words in
// plain English for a browser without scripts. Loading the page again tries again.

import { getLang, T, Tf } from './i18n.ts';
import { langMenu, pickLang, wireLang } from './lang.ts';
import { initTheme, themeButton, toggleTheme } from './theme.ts';
import { $, esc } from './util.ts';

const root = $('#home');
const { name = '', url = '', pid = '', lock = '', written = '' } = root.dataset;
initTheme();
pickLang(written || null);
root.innerHTML = `<header class="top">
  <div class="brand"><a class="wordmark" href="../../" title="${esc(T('All designs', '所有設計'))}"><span class="logo" aria-hidden="true"></span>Specfit</a></div>
  <div class="status"></div>
  <div class="actions">${langMenu(getLang())}${themeButton(esc(T('Light or dark', '切換深淺色')))}</div>
</header>
<main class="empty-view">
  <b>${esc(Tf('"{name}" is open in another Specfit', '「{name}」已經在另一個 Specfit 開著', { name }))}</b>
  <p>${esc(T('Two at once would overwrite each other, so this one leaves it alone. Your other designs work as usual.', '兩個同時開會互相覆寫，所以這邊先不開它。其他設計照常使用。'))}</p>
  ${url ? `<p><a href="${esc(url)}">${esc(T('Open it there', '到那邊打開'))}</a> <span class="mono">${esc(url)}</span></p>` : ''}
  <p>${esc(Tf('Or stop that Specfit (pid {pid}) and reload this page. If none is running, delete {lock}.', '或先停掉那個 Specfit（pid {pid}），再重新載入這頁。如果根本沒有在跑，就刪掉 {lock}。', { pid, lock }))}</p>
</main>`;
$('#btnTheme').onclick = toggleTheme;
wireLang();
