// Light or dark, kept in this browser (`sf-theme`) and shared by every design on this origin.

import { store } from './util.ts';

/** The saved choice, or the system's when there is none. */
export function initTheme(): void {
  const t = store.get('sf-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
}

function effectiveDark(): boolean {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}

export function setTheme(t: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = t;
  store.set('sf-theme', t);
}

export const toggleTheme = () => setTheme(effectiveDark() ? 'light' : 'dark');

/** The button for the top bar, `#btnTheme`. */
export const themeButton = (label: string): string =>
  `<button class="btn icon" id="btnTheme" aria-label="${label}" title="${label}"><span class="th th-l" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/></svg></span><span class="th th-d" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1z"/></svg></span></button>`;
