// Comment mode, ported from the prototype: C toggles it; click an element or drag a
// box over several; the popover sits below, above or beside what was circled, never
// on it; Enter saves through POST api/comments and the mode stays on for the next
// one; ⌘Enter ("Ask the agent") sends it to Chat instead, with what was circled.
// Esc closes the popover, a second Esc leaves the mode. Numbered dots sit
// beside an arrow's label or at an element's top-right corner.

import { dropEnd } from '../src/text.ts';
import { T, Tf } from './i18n.ts';
import { api, editable, fullLabel, hooks, liveComments, points, REG, S, statusOf, UI, viewName } from './state.ts';
import { $, $$, isEnter, toast } from './util.ts';

/** c7 → 7 */
export const numOf = (id: string) => id.slice(dropEnd(id, c => c >= '0' && c <= '9').length) || id;

export const curPane = () => $(`.pane[data-view="${UI.view}"]`);
export const innerOf = (pane: Element) => $('.pane-inner', pane);
export const findEl = (root: ParentNode, t: string) => root.querySelector<HTMLElement>(`[data-eid="${CSS.escape(t)}"]`);

export function relRect(el: Element, inner: Element) {
  const r = el.getBoundingClientRect();
  const b = inner.getBoundingClientRect();
  return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
}

interface Pop {
  targets: string[];
  anchor: Element;
  rect: DOMRect;
  edit: string | null;
}
let pop: Pop | null = null;
let selBox: HTMLElement | null = null;
export const popOpen = () => pop !== null;

/* ---------- dots ---------- */

/** Where a comment dot sits: beside an arrow's label, else the element's top-right corner. */
function dotSpot(el: Element, inner: Element) {
  const isLine = el.matches('.msg,.edge,.rel');
  const lbl = isLine ? el.querySelector('text.lbl') : null;
  if (lbl) {
    const r = relRect(lbl, inner);
    return { x: r.x + r.w + 6, y: r.y + r.h / 2 - 11 };
  }
  const r = relRect(el, inner);
  if (isLine) return { x: r.x + r.w / 2 - 11, y: r.y + r.h / 2 - 28 };
  return { x: r.x + r.w - 10, y: r.y - 10 };
}

export function renderDots(): void {
  const pane = curPane();
  const inner = innerOf(pane);
  const ov = $('.overlay', pane);
  $$('.cdot', ov).forEach(n => n.remove());
  if (S.preview || !S.data) return;
  const iw = inner.scrollWidth;
  const counts: Record<string, number> = {};
  const items = [
    ...liveComments().map(c => ({ id: c.id, kind: { applying: 'applying', queued: 'queued', open: '', applied: '' }[statusOf(c)], label: numOf(c.id), target: c.target, text: c.text })),
    ...points().map(p => ({ id: p.id, kind: 'q', label: '?', target: p.targets, text: p.text })),
  ];
  for (const c of items) {
    const t = c.target.find(x => findEl(pane, x));
    if (!t) continue;
    const p = dotSpot(findEl(pane, t)!, inner);
    const k = (counts[t] = (counts[t] ?? 0) + 1);
    const d = document.createElement('button');
    d.className = `cdot${c.kind ? ` ${c.kind}` : ''}${UI.fresh === c.id ? ' fresh' : ''}${pop?.edit === c.id ? ' editing' : ''}`;
    d.textContent = c.label;
    d.dataset.cid = c.id;
    d.title = c.kind === 'q' ? c.text : `#${c.label} ${c.text}`;
    d.style.left = `${Math.max(2, Math.min(p.x + (k - 1) * 24, iw - 26))}px`;
    d.style.top = `${Math.max(p.y, 2)}px`;
    ov.appendChild(d);
  }
  UI.fresh = null;
}

/* ---------- hover box ---------- */

function hoverBox(): HTMLElement {
  const ov = $('.overlay', curPane());
  let h = $('.hoverbox', ov);
  if (!h) {
    h = document.createElement('div');
    h.className = 'hoverbox';
    ov.appendChild(h);
  }
  return h;
}

export function showHoverOn(el: Element, soft = false): void {
  const r = relRect(el, innerOf(curPane()));
  const h = hoverBox();
  h.classList.toggle('soft', soft);
  Object.assign(h.style, { left: `${r.x - 4}px`, top: `${r.y - 4}px`, width: `${r.w + 8}px`, height: `${r.h + 8}px`, display: 'block' });
}

export function hideHover(): void {
  $$('.hoverbox').forEach(h => (h.style.display = 'none'));
}

/* ---------- mode ---------- */

export function setCommenting(on: boolean): void {
  if (on && S.preview) {
    toast(T('You cannot comment on an old version you are previewing', '預覽舊版本時不能留評論'));
    return;
  }
  // A reference page or a file shown from the tree is read-only.
  if (on && UI.node && UI.view === 'prose') {
    toast(T('This page is read-only: open design.md to comment', '這頁是唯讀的，回到 design.md 再留評論'));
    return;
  }
  if (UI.commenting === on) return;
  UI.commenting = on;
  document.body.classList.toggle('commenting', on);
  $('#btnComment').classList.toggle('on', on);
  if (on && !UI.pinned) hooks.clearRel();
  if (!on) {
    closePopover();
    hideHover();
  }
  renderModeBar();
  hooks.renderCoach();
  hooks.renderTop();
}

export function renderModeBar(): void {
  const b = $('#modeBar');
  b.hidden = !UI.commenting;
  if (!UI.commenting) return;
  b.innerHTML = `<span><b>✎ ${T('Comment mode', '評論模式')}</b> — ${T('click an element or drag over an area, write a line', '點一個元素或拖一塊區域，寫一句話')}<span class="only-key">${T(', press <kbd>Enter</kbd>', '按 <kbd>Enter</kbd>')}</span>${T('; you can keep going.', '，可以連續圈。')}${
    S.round ? ` <span class="q">${T('The agent is applying; new comments wait for the next round.', 'agent 套用中，新評論會排進下一輪。')}</span>` : ''
  }</span><button class="btn sm" data-mode-exit>${T('Leave', '離開')} <kbd class="only-key">Esc</kbd></button>`;
}

/* ---------- popover ---------- */

export function targetLabel(targets: string[]): string {
  if (targets.length === 1) return fullLabel(targets[0]!);
  const r = REG.get(targets[0]!);
  const v = r ? viewName(r.view) : '';
  const names = targets
    .slice(0, 2)
    .map(t => REG.get(t)?.label ?? t)
    .join(T(', ', '、'));
  return Tf('{v} · {n} elements ({names})', '{v} · {n} 個元素（{names}）', { v, n: targets.length, names: names + (targets.length > 2 ? '…' : '') });
}

export function openPopover(targets: string[], anchor: Element, editId?: string): void {
  const p = $('#popover');
  const c = editId ? S.data?.doc.comments.find(x => x.id === editId) : undefined;
  pop = { targets, anchor, rect: anchor.getBoundingClientRect(), edit: c ? c.id : null };
  $('#popKind').textContent = c ? T(`Edit #${numOf(c.id)}`, `編輯 #${numOf(c.id)}`) : T('About', '針對');
  $('#popTarget').textContent = targetLabel(c ? c.target : targets);
  const ta = $<HTMLTextAreaElement>('#popText');
  ta.value = c ? c.text : '';
  ta.classList.remove('need');
  ta.placeholder = T('What should change here? Type, or dictate', '這裡要怎麼改？打字，或用聽寫口述');
  $('#popHint').innerHTML =
    S.round && !c
      ? T('The agent is applying · this one waits for the next round', '套用中 · 這則排進下一輪')
      : `<span class="only-key">${c ? T('Enter saves · Esc cancels', 'Enter 儲存 · Esc 取消') : T('Enter saves · ⌘Enter asks the agent · Esc cancels', 'Enter 儲存 · ⌘Enter 問 agent · Esc 取消')}</span>`;
  $('#popDel').hidden = !c;
  // A comment already saved is edited here; asking about it is Chat's.
  $('#popAsk').hidden = !!c;
  $('#popSave').textContent = c ? T('Update', '更新') : T('Comment', '留評論');
  p.hidden = false;
  p.classList.remove('shake');
  placePopover();
  const el = targets.length === 1 ? findEl(curPane(), targets[0]!) : null;
  if (el) showHoverOn(el);
  else hideHover();
  $$('.cdot').forEach(d => d.classList.toggle('editing', !!c && d.dataset.cid === c.id));
  setTimeout(() => {
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, 0);
}

export function placePopover(): void {
  const p = $('#popover');
  if (p.hidden || !pop) return;
  const a = pop.anchor;
  const r = a.isConnected ? a.getBoundingClientRect() : pop.rect;
  const M = 12;
  const G = 10;
  const vw = document.documentElement.clientWidth;
  const vh = innerHeight;
  const pw = p.offsetWidth;
  const ph = p.offsetHeight;
  const clampX = (x: number) => Math.max(M, Math.min(x, vw - pw - M));
  const clampY = (y: number) => Math.max(M, Math.min(y, vh - ph - M));
  let left: number;
  let top: number;
  if (vh - r.bottom - M >= ph + G) {
    top = r.bottom + G;
    left = clampX(r.left);
  } else if (r.top - M >= ph + G) {
    top = r.top - ph - G;
    left = clampX(r.left);
  } else if (vw - r.right - M >= pw + G) {
    left = r.right + G;
    top = clampY(r.top);
  } else if (r.left - M >= pw + G) {
    left = r.left - pw - G;
    top = clampY(r.top);
  } else {
    left = clampX(r.left);
    top = vh - r.bottom > r.top ? vh - ph - M : M;
  }
  p.style.left = `${left}px`;
  p.style.top = `${top}px`;
}

export function closePopover(keepSel = false): void {
  $('#popover').hidden = true;
  pop = null;
  if (!keepSel && selBox) {
    selBox.remove();
    selBox = null;
  }
  $$('.cdot.editing').forEach(d => d.classList.remove('editing'));
  hideHover();
}

/** Clicking elsewhere keeps what was typed: a non-empty draft is saved, an empty one dropped. */
export function commitOrClose(): void {
  if (!pop) return;
  const text = $<HTMLTextAreaElement>('#popText').value.trim();
  const c = pop.edit ? S.data?.doc.comments.find(x => x.id === pop!.edit) : undefined;
  if (text && (!c || c.text !== text)) void saveComment();
  else closePopover();
}

/** Sends what was typed to the agent in Chat, about what was circled, instead of saving a comment. */
function askAgent(): void {
  if (!pop || pop.edit) return;
  const text = needText();
  if (!text) return;
  const { targets } = pop;
  closePopover();
  hooks.askAgent(targets, text);
}

/** What the popover holds; empty, it asks for a line and shakes. */
function needText(): string {
  const ta = $<HTMLTextAreaElement>('#popText');
  const text = ta.value.trim();
  if (!text) {
    ta.classList.add('need');
    ta.placeholder = T('Write a line first, or press Esc to cancel', '先寫一句話，或按 Esc 取消');
    const p = $('#popover');
    p.classList.remove('shake');
    void p.offsetWidth;
    p.classList.add('shake');
    ta.focus();
  }
  return text;
}

async function saveComment(): Promise<void> {
  if (!pop) return;
  const text = needText();
  if (!text) return;
  const { edit, targets } = pop;
  closePopover();
  try {
    if (edit) {
      await api('PATCH', `api/comments/${encodeURIComponent(edit)}`, { text });
      UI.focusComment = edit;
      toast(T(`Updated comment #${numOf(edit)}`, `已更新評論 #${numOf(edit)}`));
    } else {
      const r = await api<{ comment: { id: string } }>('POST', 'api/comments', { target: targets, text });
      UI.fresh = r.comment.id;
      UI.focusComment = r.comment.id;
      UI.side = 'comments';
      if (S.round) toast(T(`Comment #${numOf(r.comment.id)} waits for the next round`, `評論 #${numOf(r.comment.id)} 已排進下一輪`));
    }
    await hooks.reload();
  } catch (e) {
    toast(Tf('Not saved: {m}', '沒有存起來：{m}', { m: (e as Error).message }));
  }
}

export async function deleteComment(id: string): Promise<void> {
  try {
    await api('DELETE', `api/comments/${encodeURIComponent(id)}`);
    toast(T(`Deleted comment #${numOf(id)}`, `已刪除評論 #${numOf(id)}`));
    await hooks.reload();
  } catch (e) {
    toast(Tf('Not deleted: {m}', '沒有刪掉：{m}', { m: (e as Error).message }));
  }
}

export async function updateComment(id: string, text: string): Promise<void> {
  try {
    await api('PATCH', `api/comments/${encodeURIComponent(id)}`, { text });
    await hooks.reload();
  } catch (e) {
    toast(Tf('Not saved: {m}', '沒有存起來：{m}', { m: (e as Error).message }));
  }
}

/* ---------- pointer: click or drag in comment mode; hover elsewhere ---------- */

export function initCommentMode(scheduleRel: (t: string | null) => void): void {
  const panes = $('#panes');
  let drag: { x0: number; y0: number; moved: boolean; inner: HTMLElement; box: HTMLElement | null } | null = null;

  panes.addEventListener('pointerdown', e => {
    if (!UI.commenting || e.button !== 0) return;
    if ((e.target as Element).closest('.cdot')) return;
    drag = { x0: e.clientX, y0: e.clientY, moved: false, inner: innerOf(curPane()), box: null };
    e.preventDefault();
  });

  window.addEventListener('pointermove', e => {
    if (drag) {
      const dx = e.clientX - drag.x0;
      const dy = e.clientY - drag.y0;
      if (!drag.moved && Math.hypot(dx, dy) > 6) {
        if (pop) commitOrClose();
        drag.moved = true;
        drag.box = document.createElement('div');
        drag.box.className = 'selbox';
        $('.overlay', curPane()).appendChild(drag.box);
        hideHover();
      }
      if (drag.moved && drag.box) {
        const b = drag.inner.getBoundingClientRect();
        Object.assign(drag.box.style, {
          left: `${Math.min(e.clientX, drag.x0) - b.left}px`,
          top: `${Math.min(e.clientY, drag.y0) - b.top}px`,
          width: `${Math.abs(dx)}px`,
          height: `${Math.abs(dy)}px`,
        });
      }
      return;
    }
    const target = e.target as Element;
    if (target.closest?.('#relHint')) return;
    if (!panes.contains(target)) {
      if (UI.hoverEid) {
        UI.hoverEid = null;
        if (!pop) hideHover();
        scheduleRel(null);
      }
      return;
    }
    const el = target.closest?.('[data-eid]') as HTMLElement | null;
    const eid = el?.dataset.eid ?? null;
    if (eid === UI.hoverEid) return;
    UI.hoverEid = eid;
    if (UI.commenting) {
      if (pop) return;
      if (el) showHoverOn(el);
      else hideHover();
    } else scheduleRel(eid);
  });

  window.addEventListener('pointerup', e => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) {
      const el = (e.target as Element).closest?.('[data-eid]') as HTMLElement | null;
      if (pop) commitOrClose();
      if (el && curPane().contains(el)) openPopover([el.dataset.eid!], el);
      return;
    }
    const sel = { l: Math.min(e.clientX, d.x0), r: Math.max(e.clientX, d.x0), t: Math.min(e.clientY, d.y0), b: Math.max(e.clientY, d.y0) };
    const hits = $$('[data-eid]', curPane()).filter(el => {
      const r = el.getBoundingClientRect();
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      return cx >= sel.l && cx <= sel.r && cy >= sel.t && cy <= sel.b;
    });
    const top = hits.filter(el => !hits.some(o => o !== el && o.contains(el)));
    if (!top.length) {
      d.box?.remove();
      toast(T('There is no element in that area', '這塊區域裡沒有元素'));
      return;
    }
    selBox = d.box;
    openPopover(
      top.map(el => el.dataset.eid!),
      d.box!,
    );
  });

  panes.addEventListener('pointerleave', () => {
    if (UI.commenting && !drag) hideHover();
  });

  $('#popSave').onclick = () => void saveComment();
  $('#popAsk').onclick = askAgent;
  $('#popDel').onclick = () => {
    const id = pop?.edit;
    closePopover();
    if (id) void deleteComment(id);
  };
  const ta = $<HTMLTextAreaElement>('#popText');
  ta.addEventListener('keydown', e => {
    if (isEnter(e) && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      askAgent();
    } else if (isEnter(e) && !e.shiftKey) {
      e.preventDefault();
      void saveComment();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePopover();
    }
  });
  ta.addEventListener('input', () => ta.classList.remove('need'));
  panes.addEventListener('scroll', () => placePopover(), { passive: true });
  window.addEventListener('scroll', () => placePopover(), { passive: true });
}

/** Opens the editor on a comment dot (from a click on the dot). */
export function editFromDot(dot: HTMLElement): void {
  const c = S.data?.doc.comments.find(x => x.id === dot.dataset.cid);
  if (!c || !editable(c)) return;
  const el = c.target.map(t => findEl(curPane(), t)).find(Boolean);
  openPopover(c.target, el ?? dot, c.id);
}
