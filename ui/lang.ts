// The language menu both pages share, and which language a page opens in.
// Order: ?lang= (a link or a test), the choice kept in this browser (`sf-lang`, next to
// `sf-theme`), a `lang` actually written in a specfit.json, then the browser's language:
// zh-TW, zh-HK, zh-MO and zh-Hant are Traditional, any other zh Simplified, and anything
// else English. Choosing writes no file: it is a setting of this browser. The page follows
// the browser, and so does the agent in Discuss when no specfit.json sets a lang; the
// agent's other replies and the exports do not.

import { setLang, T, type Lang } from './i18n.ts';
import { esc, store } from './util.ts';

const LANGS: [Lang, string][] = [
  ['en', 'English'],
  ['zh-TW', '繁體中文'],
  ['zh-CN', '简体中文'],
];
const valid = (l: string | null | undefined): l is Lang => LANGS.some(([x]) => x === l);

/** The page language a browser language tag asks for. */
export function fromBrowser(tag: string | undefined): Lang {
  const t = (tag ?? '').toLowerCase().replace(/_/g, '-');
  if (t !== 'zh' && !t.startsWith('zh-')) return 'en';
  return /^zh-(tw|hk|mo|hant)(-|$)/.test(t) ? 'zh-TW' : 'zh-CN';
}

/** Sets the page's language and returns it. `written` is the lang a specfit.json holds, or null. */
export function pickLang(written: string | null): Lang {
  const asked = new URLSearchParams(location.search).get('lang');
  const l = valid(asked) ? asked : valid(store.get('sf-lang')) ? (store.get('sf-lang') as Lang) : valid(written) ? written : fromBrowser(navigator.language);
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
