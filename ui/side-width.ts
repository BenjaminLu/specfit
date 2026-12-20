// How wide the panel on the right is: its own width, or wider, by dragging the edge between it and
// the middle, with the arrow keys on that edge, or with the button at the right of the tabs. Kept in this browser.
// The middle keeps at least MIDDLE px, so a small window leaves nothing to widen and the controls go.

import { T } from './i18n.ts';
import { $, store } from './util.ts';

const MIDDLE = 420;
const STEP = 24;
const GAPS = 32;
const KEY = 'sf-side';

/** What the person asked for; what fits may be less. Null: the panel's own width. */
let want: number | 'wide' | null = null;
let now = { normal: 0, max: 0, width: 0 };
/** Does a change of the width, and draws the middle for the room it then has. */
let around: (change: () => void) => void = f => f();

/** Whole window: only the header and the panel. Not kept across a reload. */
let whole = false;

const phone = () => matchMedia('(max-width: 860px)').matches;
const clamp = (w: number) => Math.round(Math.max(now.normal, Math.min(now.max, w)));
const half = () => clamp(window.innerWidth / 2);

/** Wider than halfway between the two widths the button switches between. */
export const isWide = () => now.width > (now.normal + half()) / 2;

/** Sets the width for the window as it is. */
export function fitSide(): void {
  if (phone()) {
    if (whole) setWhole(false);
    return;
  }
  const app = $('#app');
  const cs = getComputedStyle(app);
  const px = (v: string) => parseFloat(v) || 0;
  now.normal = px(cs.getPropertyValue('--side-normal'));
  now.max = Math.max(now.normal, Math.floor(app.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.getPropertyValue('--rail')) - GAPS - MIDDLE));
  now.width = want === null ? now.normal : want === 'wide' ? half() : clamp(want);
  if (want === null) app.style.removeProperty('--side');
  else app.style.setProperty('--side', `${now.width}px`);
  app.classList.toggle('side-fixed', now.max - now.normal < STEP);
  const grip = $('#sideGrip');
  syncActs();
  for (const [k, v] of Object.entries({ valuemin: now.normal, valuemax: now.max, valuenow: now.width })) grip.setAttribute(`aria-${k}`, String(v));
}

function set(w: number | 'wide' | null, keep = true): void {
  want = typeof w === 'number' && w <= now.normal ? null : w;
  if (keep) store.set(KEY, String(want ?? ''));
  around(fitSide);
}

export const toggleWide = () => set(isWide() ? null : 'wide');

export const inWhole = () => whole;

/** Takes the whole window for the header and the panel, or gives it back. */
export function setWhole(on: boolean): void {
  whole = on;
  $('#app').classList.toggle('sidemax', on);
  around(fitSide);
}

const ICON = {
  wide: { off: 'M13 8H4M7.5 4.5 4 8l3.5 3.5M2 3v10', on: 'M3 8h9M8.5 4.5 12 8l-3.5 3.5M14 3v10' },
  whole: { off: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9', on: 'M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5 14 2M6.5 9.5 2 14' },
};

/** The two buttons at the right of the tabs, drawn once; `syncActs` keeps them true to the state. */
export const sideActsHTML = () =>
  `<span class="side-acts">${(['wide', 'whole'] as const).map(k => `<button data-side="${k}"><svg viewBox="0 0 16 16" aria-hidden="true"><path/></svg></button>`).join('')}</span>`;

function syncActs(): void {
  const state = { wide: isWide(), whole };
  const name = {
    wide: { off: T('Widen the panel to about half the window', '把面板加寬到約半個視窗'), on: T('Back to the normal width', '回到一般寬度') },
    whole: { off: T('The whole window (press again to come back)', '整個視窗（再按一次回來）'), on: T('Back to the layout as it was', '回到原本的版面') },
  };
  for (const k of ['wide', 'whole'] as const) {
    const b = $<HTMLElement>(`[data-side="${k}"]`);
    const on = state[k];
    const label = name[k][on ? 'on' : 'off'];
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', label);
    b.title = label;
    b.querySelector('path')!.setAttribute('d', ICON[k][on ? 'on' : 'off']);
  }
}

export function initSideWidth(redraw: typeof around): void {
  around = redraw;
  const kept = store.get(KEY);
  want = kept === 'wide' ? kept : Number(kept) > 0 ? Number(kept) : null;
  const grip = $('#sideGrip');
  grip.title = T('Drag to make the panel wider; double-click for its own width', '拖動可以加寬面板，雙擊回到原本的寬度');
  grip.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    grip.focus({ preventScroll: true });
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const from = { x: e.clientX, width: now.width };
    let raf = 0;
    let to: number | null = null;
    const move = (m: PointerEvent) => {
      to = clamp(from.width + from.x - m.clientX);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => set(to, false));
    };
    const end = () => {
      cancelAnimationFrame(raf);
      grip.removeEventListener('pointermove', move);
      document.body.classList.remove('resizing');
      if (to !== null) set(to);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', end, { once: true });
  });
  $('.side-acts').addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-side]');
    if (b?.dataset.side === 'wide') toggleWide();
    else if (b) setWhole(!whole);
  });
  grip.addEventListener('dblclick', () => set(null));
  grip.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const to = { ArrowLeft: now.width + STEP, ArrowRight: now.width - STEP, Home: now.normal, End: now.max }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    set(clamp(to));
  });
  fitSide();
}
