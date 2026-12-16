// UI copy: every string goes through T(en, zhTW); zh-CN is zh-TW converted by
// opencc-js (Taiwan → mainland). The design's own text is never translated.

import { Converter } from 'opencc-js/t2cn';

export type Lang = 'en' | 'zh-TW' | 'zh-CN';

let lang: Lang = 'zh-TW';
let toCN: ((s: string) => string) | undefined;
const cache = new Map<string, string>();

export const getLang = () => lang;

export function setLang(l: string | null | undefined): void {
  lang = l === 'en' || l === 'zh-CN' ? l : 'zh-TW';
  document.documentElement.lang = lang;
}

export function T(en: string, zhTW: string): string {
  if (lang === 'en') return en;
  if (lang === 'zh-TW') return zhTW;
  let out = cache.get(zhTW);
  if (out === undefined) {
    toCN ??= Converter({ from: 'tw', to: 'cn' });
    out = toCN(zhTW);
    cache.set(zhTW, out);
  }
  return out;
}

/** A check message ({ en, zhTW }) in the page's language. */
export const msg = (m: { en: string; zhTW: string }) => T(m.en, m.zhTW);
