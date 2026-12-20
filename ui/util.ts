// Small DOM and text helpers shared by the page's modules.

export const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T;
export const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => [...r.querySelectorAll(s)] as T[];
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Approximate text width in px: CJK is one em, Latin about 0.56 em (0.6 in mono). */
export function tw(s: string, size: number, mono = false): number {
  let w = 0;
  for (const ch of String(s)) w += ch.codePointAt(0)! > 0x2e80 ? size : size * (mono ? 0.6 : 0.56);
  return w;
}
export function trunc(s: string, n: number): string {
  const a = [...String(s)];
  return a.length > n ? `${a.slice(0, n).join('')}…` : String(s);
}
export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch {
      // private window or blocked storage: the setting just isn't remembered
    }
  },
};

/** A line at the bottom right for a few seconds; `long` is a list to read, kept longer and wrapped. */
export function toast(msg: string, kind?: 'ok' | 'long'): void {
  const t = document.createElement('div');
  t.className = `toast${kind ? ` ${kind}` : ''}`;
  t.textContent = msg;
  const box = $('#toasts');
  // Above the chat's input while that is on the screen, never over it.
  const input = document.getElementById('composer')?.getBoundingClientRect();
  box.style.bottom = input?.height && input.top < innerHeight && input.bottom > 0 ? `${Math.max(18, innerHeight - input.top + 8)}px` : '';
  box.appendChild(t);
  setTimeout(
    () => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 260);
    },
    kind === 'long' ? Math.min(20_000, 5000 + msg.length * 60) : 2600,
  );
}

/** The key belongs to a word being composed: Safari has `isComposing` false when one ends, and only the keyCode says so. */
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
export const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !composing(e);

/** Copies straight from the click; false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
