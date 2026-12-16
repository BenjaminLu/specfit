// The words around an export, in the design's configured language (specfit.json
// `lang`), with the page's rules: every string goes through T(en, zhTW), zh-CN is
// zh-TW converted by opencc-js, and Tf puts design text in after the conversion so
// it is never converted. The page has its own copy in ui/i18n.ts, bound to the page.

import { Converter } from 'opencc-js/t2cn';
import type { Lang } from '../agent.ts';

let toCN: ((s: string) => string) | undefined;
const cache = new Map<string, string>();

export interface Words {
  lang: Lang;
  T(en: string, zhTW: string): string;
  Tf(en: string, zhTW: string, vars: Record<string, string | number>): string;
}

export function words(lang: Lang = 'zh-TW'): Words {
  const T = (en: string, zhTW: string): string => {
    if (lang === 'en') return en;
    if (lang === 'zh-TW') return zhTW;
    let out = cache.get(zhTW);
    if (out === undefined) {
      toCN ??= Converter({ from: 'tw', to: 'cn' });
      out = toCN(zhTW);
      cache.set(zhTW, out);
    }
    return out;
  };
  const Tf = (en: string, zhTW: string, vars: Record<string, string | number>) =>
    T(en, zhTW).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return { lang, T, Tf };
}
