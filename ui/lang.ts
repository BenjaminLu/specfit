// The language menu both pages share, and which language a page opens in.
// Order: ?lang= (a link or a test), the choice kept in this browser (`sf-lang`, next to
// `sf-theme`), then the language in specfit.json. The page never follows the browser's
// language, and choosing writes no file: it is a setting of this browser.

import { setLang, T, type Lang } from './i18n.ts';
import { esc, store } from './util.ts';

const LANGS: [Lang, string][] = [
  ['en', 'English'],
  ['zh-TW', '繁體中文'],
  ['zh-CN', '简体中文'],
];
const valid = (l: string | null | undefined): l is Lang => LANGS.some(([x]) => x === l);

/** Sets the page's language and returns it. */
export function pickLang(configLang: string): Lang {
  const asked = new URLSearchParams(location.search).get('lang');
  const l = valid(asked) ? asked : valid(store.get('sf-lang')) ? (store.get('sf-lang') as Lang) : valid(configLang) ? configLang : 'zh-TW';
  setLang(l);
  return l;
}

/** The menu for the top bar; `wireLang` makes it work. */
export const langMenu = (current: Lang): string =>
  `<select class="btn lang" id="lang" aria-label="${esc(T('Language', '語言'))}">${LANGS.map(([l, name]) => `<option value="${l}"${l === current ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select>`;

/** Keeps the choice and draws the page again in it; a `?lang=` in the address would win, so it goes. */
export function wireLang(): void {
  const menu = document.getElementById('lang') as HTMLSelectElement;
  menu.onchange = () => {
    store.set('sf-lang', menu.value);
    const url = new URL(location.href);
    url.searchParams.delete('lang');
    history.replaceState(null, '', url);
    location.reload();
  };
}
