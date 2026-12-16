// How wide the panel on the right is: its own width, or wider, by dragging the edge between it and
// the middle, with the arrow keys on that edge, or with the button in the Chat tab. Kept in this browser.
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

const phone = () => matchMedia('(max-width: 860px)').matches;
const clamp = (w: number) => Math.round(Math.max(now.normal, Math.min(now.max, w)));
const half = () => clamp(window.innerWidth / 2);

/** Wider than halfway between the two widths the button switches between. */
export const isWide = () => now.width > (now.normal + half()) / 2;

/** Sets the width for the window as it is. */
export function fitSide(): void {
  if (phone()) return;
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
  for (const [k, v] of Object.entries({ valuemin: now.normal, valuemax: now.max, valuenow: now.width })) grip.setAttribute(`aria-${k}`, String(v));
}

function set(w: number | 'wide' | null, keep = true): void {
  want = typeof w === 'number' && w <= now.normal ? null : w;
  if (keep) store.set(KEY, String(want ?? ''));
  around(fitSide);
}

export const toggleWide = () => set(isWide() ? null : 'wide');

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
