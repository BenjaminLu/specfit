// The right-hand panel, ported from the prototype: Discuss (ui/discuss.ts), Chat (the agent chat, ui/chat.ts;
// open on load), Comments (the comments in design.md, editable; during a round, its comments are
// applying and new ones wait for the next) and Changes (what the current version
// changed against the one before, grouped by comment after an apply round, with undo /
// redo through the server).

import type { Comment } from '../src/model.ts';
import type { Point } from '../src/points.ts';
import { chatHTML, renderCtx } from './chat.ts';
import { deleteComment, findEl, numOf, showHoverOn, curPane, hideHover, popOpen, targetLabel, updateComment } from './comment-mode.ts';
import { answerPoints, lightDiscuss, renderDiscuss, renderStrip, renderTalk } from './discuss.ts';
import { T, Tf } from './i18n.ts';
import { afterScopeCard, scopeCardHTML, scopeCardShown } from './scope-card.ts';
import { api, editable, fullLabel, hooks, liveComments, noteText, pageName, points, S, statusOf, UI, type Mark } from './state.ts';
import { $, $$, esc, isEnter, toast, trunc } from './util.ts';

export function setSide(t: typeof UI.side): void {
  hooks.setMax(false);
  UI.side = t;
  renderSide();
}

const hm = (at: string) => /T(\d\d:\d\d)/.exec(at)?.[1] ?? at;

function cardHTML(c: Comment): string {
  const targets = c.target;
  const label = targets.length ? targetLabel(targets) : T('(no element)', '（沒有元素）');
  const st = statusOf(c);
  const pill = {
    open: `<span class="pill open">${T('To apply', '待套用')}</span>`,
    queued: `<span class="pill queued">${T('Next round', '下一輪')}</span>`,
    applying: `<span class="pill">${T('Applying…', '套用中…')}</span>`,
    applied: `<span class="pill">${T('Applied', '已套用')}</span>`,
  }[st];
  return `<div class="card${UI.focusComment === c.id ? ' focus' : ''}${st === 'queued' ? ' is-queued' : ''}" data-cid="${esc(c.id)}"><div class="card-h"><span class="num${st === 'applied' ? ' done' : ''}">${esc(numOf(c.id))}</span><span class="tgt" title="${esc(label)}">${esc(label)}</span></div>
    <div class="card-t" data-text="${esc(c.id)}">${esc(c.text)}</div>
    <div class="card-f">${pill}<span>${esc(hm(c.at))}</span><span class="sp"></span>${
      editable(c) ? `<button class="lnk" data-edit="${esc(c.id)}">${T('Edit', '編輯')}</button><button class="lnk" data-del="${esc(c.id)}">${T('Delete', '刪除')}</button>` : ''
    }</div></div>`;
}

/** An open point, to answer or delete by hand: a new text makes it a comment like any other. */
function pointHTML(p: Point): string {
  const c = S.data!.doc.comments.find(x => x.id === p.id)!;
  const label = p.targets.length ? targetLabel(p.targets) : T('(no element)', '（沒有元素）');
  return `<div class="card" data-cid="${esc(p.id)}"><div class="card-h"><span class="num q">?</span><span class="tgt" title="${esc(label)}">${esc(label)}</span></div><div class="card-t" data-text="${esc(p.id)}">${esc(p.text)}</div><div class="card-f">${
    p.comment ? `<span>${esc(Tf('Your comment: {t}', '你的評論：{t}', { t: trunc(p.comment, 26) }))}</span>` : ''
  }<span class="sp"></span>${
    editable(c) ? `<button class="lnk" data-edit="${esc(p.id)}">${T('Write the decision', '直接寫決定')}</button><button class="lnk" data-del="${esc(p.id)}">${T('Delete', '刪除')}</button>` : ''
  }</div></div>`;
}

function commentsHTML(): string {
  const doc = S.data?.doc;
  if (!doc) return '';
  const live = liveComments();
  const open = points();
  const done = doc.comments.filter(c => c.status === 'applied');
  let s = '';
  if (open.length) {
    s += `<div class="card qcard"><div class="qh">${T(`${open.length} question${open.length === 1 ? ' waits' : 's wait'} for your decision`, `${open.length} 個問題等你決定`)}</div><div class="card-t">${T(
      'They are not comments yet, so Apply leaves them alone. Answer them in Discuss; what you decide becomes comments.',
      '它們還不是評論，套用時不會動到。到「討論」用選的回答，決定後才會變成評論。',
    )}</div><div class="card-f"><button class="btn sm" data-points>${T('Answer in Discuss', '到討論回答')}</button></div></div><details class="applied" data-k="points"><summary>${T('See the questions ▸', '看有哪些問題 ▸')}</summary>${open.map(pointHTML).join('')}</details>`;
  }
  if (!live.length) {
    if (!open.length) s += `<div class="empty-note">${done.length ? T('Every comment so far is applied ✓<br>', '這一輪的評論都套用了 ✓<br>') : ''}${T('Press <kbd>C</kbd>, click an element or drag over an area,<br>and leave a line.', '按 <kbd>C</kbd>，點一個元素或拖一塊區域，<br>留一句話。')}</div>`;
  } else {
    const groups = (
      [
        ['applying', T('The agent is applying', 'agent 套用中')],
        ['open', T('To apply', '待套用')],
        ['queued', T('Next round', '排進下一輪')],
      ] as const
    )
      .map(([st, h]) => [h, live.filter(c => statusOf(c) === st)] as const)
      .filter(g => g[1].length);
    for (const [h, list] of groups) {
      if (groups.length > 1 || open.length) s += `<div class="sec-h">${h} · ${list.length}</div>`;
      s += list.map(cardHTML).join('');
    }
  }
  if (done.length) s += `<details class="applied"><summary>${T(`${done.length} applied ▸`, `已套用 ${done.length} 則 ▸`)}</summary>${done.map(cardHTML).join('')}</details>`;
  return s;
}

export const KIND = () => ({ new: T('Added', '新增'), mod: T('Changed', '修改'), del: T('Removed', '刪除') });

const changeRow = (t: string, k: Mark, n: number, collateral = false) => {
  const label = fullLabel(t);
  return `<button class="ch ${k}" data-jump="${esc(t)}" data-kind="${k}" style="animation-delay:${n * 40}ms"><span class="bar2"></span><span class="k">${KIND()[k]}</span><span class="w" title="${esc(label)}">${esc(label)}</span>${
    collateral ? `<span class="co" title="${esc(T('Changed to keep the views consistent', '為了保持一致而連帶修改'))}">${T('Linked', '連帶')}</span>` : ''
  }</button>`;
};

/** An apply round's changes under the comment each answers. */
function groupsHTML(): string {
  const d = S.data!;
  let n = 0;
  return d
    .changes!.map(g => {
      const c = g.src ? d.doc.comments.find(x => x.id === g.src) : undefined;
      const head = c
        ? `<span class="num${g.question ? ' q' : ''}">${esc(numOf(c.id))}</span><span>${esc(c.text)}</span>`
        : `<span class="num">·</span><span>${T('Changed to keep the views consistent', '為了保持一致而連帶修改')}</span>`;
      const rows = g.question
        ? `<button class="ch question" data-ask="${esc(g.src ?? '')}"><span class="bar2"></span><span class="k">${T('The agent asks', 'agent 有問題')}</span><span class="w">${T('Nothing changed; answer the question in Discuss', '沒有改動；到「討論」回答')}</span></button>`
        : g.items.map(it => changeRow(it.target, it.kind, n++, it.collateral)).join('');
      return `<div class="ch-group"><div class="ch-src">${head}</div>${rows}</div>`;
    })
    .join('');
}

function changesHTML(): string {
  const d = S.data;
  if (!d) return '';
  const i = d.history.findIndex(h => h.v === d.version);
  const prev = i > 0 ? d.history[i - 1] : undefined;
  const next = i >= 0 && i < d.history.length - 1 ? d.history[i + 1] : undefined;
  const entries = Object.entries(d.diff);
  const undoLabel = d.changes ? T('Undo this round', '撤銷這一輪') : T(`Undo v${d.version}`, `撤銷 v${d.version}`);
  const buttons = `${prev ? `<button class="btn sm" data-act="undo">${undoLabel} <kbd>Z</kbd></button>` : ''}${
    next ? `<button class="btn sm" data-act="redo">${T(`Redo v${next.v}`, `重做 v${next.v}`)} <kbd>⇧Z</kbd></button>` : ''
  }`;
  if (!prev) return `<div class="empty-note">${T('This is the first version.<br>What the next one changes shows here.', '這是第一版。<br>下一版改了什麼會列在這裡。')}${next ? `<br><br>${buttons}` : ''}</div>`;
  let s = `<div class="ch-head"><b>v${prev.v} → v${d.version}</b><span class="muted small">${esc(T(`${entries.length} changes`, `${entries.length} 處改動`))}</span><span class="sp"></span>${buttons}</div>`;
  if (d.changes?.length) {
    if (UI.marksCleared === d.version) s += `<div class="ch-cleared">${T('The marks on the diagrams are cleared; the items below still jump there.', '圖上的標示已清除；點下面的項目仍會跳過去並閃一下。')}</div>`;
    return s + groupsHTML();
  }
  s += `<div class="ch-src"><span>${esc(noteText(d.history[i]!.note))}</span></div>`;
  if (!entries.length) return `${s}<div class="empty-note">${T('No element changed in this version<br>(a comment or a layout-only edit).', '這一版沒有改到元素<br>（只有評論或排版）。')}</div>`;
  if (UI.marksCleared === d.version) s += `<div class="ch-cleared">${T('The marks on the diagrams are cleared; the items below still jump there.', '圖上的標示已清除；點下面的項目仍會跳過去並閃一下。')}</div>`;
  const order = { new: 0, mod: 1, del: 2 } as const;
  s += entries
    .sort((a, b) => order[a[1]] - order[b[1]])
    .map(([t, k], n) => changeRow(t, k, n))
    .join('');
  return s;
}

/** What the Comments or the Changes tab shows. */
let drawn = '';

export function renderSide(): void {
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === UI.side));
  $('#tcComments').textContent = String(liveComments().length);
  $('#tcDiscuss').textContent = String(points().length || '');
  $('#tcChanges').textContent = String(Object.keys(S.data?.diff ?? {}).length);
  const chat = UI.side === 'chat';
  $('.side').classList.toggle('chat', chat);
  $('#composer').hidden = !chat;
  $('#discFoot').hidden = UI.side !== 'discuss';
  $('#btnAgent').classList.toggle('on', chat);
  const body = $('#sideBody');
  lightDiscuss();
  renderStrip();
  renderTalk();
  if (scopeCardShown()) {
    // A PRD design not written yet: the card, in Discuss's place.
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === 'discuss'));
    $('#discFoot').hidden = true;
    const html = scopeCardHTML();
    if (body.dataset.tab !== 'prd' || html !== drawn) {
      const ta = document.activeElement?.id === 'scNote' ? (document.activeElement as HTMLTextAreaElement) : null;
      const caret = ta ? [ta.selectionStart, ta.selectionEnd] : null;
      body.innerHTML = drawn = html;
      body.dataset.tab = 'prd';
      if (caret) {
        const n = $<HTMLTextAreaElement>('#scNote');
        n?.focus();
        n?.setSelectionRange(caret[0]!, caret[1]!);
      }
    }
    afterScopeCard();
    return;
  }
  if (UI.side === 'discuss') {
    renderDiscuss(body.dataset.tab !== 'discuss');
    body.dataset.tab = 'discuss';
    return;
  }
  // A comment being edited in place survives the redraw: its text, caret and focus, and the panel's scroll.
  const html = UI.side === 'chat' ? chatHTML() : UI.side === 'comments' ? commentsHTML() : changesHTML();
  const inp = body.querySelector<HTMLInputElement>('input.edit-in:not([data-done])');
  // Nothing new: a button pressed right now must still be there when the mouse comes up.
  if (!chat && !inp && body.dataset.tab === UI.side && html === drawn) return;
  drawn = html;
  const editing = inp && document.activeElement === inp ? { id: inp.closest<HTMLElement>('[data-text]')!.dataset.text!, value: inp.value, from: inp.selectionStart, to: inp.selectionEnd } : null;
  if (inp) inp.dataset.moving = '1';
  const same = body.dataset.tab === UI.side;
  const top = same ? body.scrollTop : 0;
  // The chat follows its newest turn only when the reader was already there, or a turn was added; open step lists stay open.
  const atBottom = !same || body.scrollHeight - body.scrollTop - body.clientHeight < 48;
  const open = same ? new Set($$<HTMLDetailsElement>('details[open][data-k]', body).map(d => d.dataset.k)) : new Set<string | undefined>();
  const turns = String(S.log.lines.length + (S.round || S.chat ? 1 : 0));
  const grew = body.dataset.turns !== turns;
  body.dataset.turns = turns;
  body.dataset.tab = UI.side;
  body.innerHTML = html;
  for (const d of $$<HTMLDetailsElement>('details[data-k]', body)) if (open.has(d.dataset.k)) d.open = true;
  if (editing) startEdit(editing.id, editing);
  if (chat) {
    body.scrollTop = UI.modelOpen ? 0 : atBottom || grew ? body.scrollHeight : top;
    renderCtx();
  } else body.scrollTop = top;
}

/** Turns comment `id`'s text into an input; Enter or leaving it saves, Esc cancels. `keep` restores a draft across a redraw. */
function startEdit(id: string, keep?: { value: string; from: number | null; to: number | null }): void {
  const c = S.data?.doc.comments.find(x => x.id === id);
  const box = $(`[data-text="${CSS.escape(id)}"]`, $('#sideBody'));
  if (!c || !box || !editable(c)) return;
  box.innerHTML = `<input class="edit-in" value="${esc(keep?.value ?? c.text)}" aria-label="${esc(T(`Edit comment #${numOf(c.id)}`, `編輯評論 #${numOf(c.id)}`))}">`;
  const inp = $<HTMLInputElement>('input', box);
  inp.focus({ preventScroll: !!keep });
  if (keep) inp.setSelectionRange(keep.from ?? inp.value.length, keep.to ?? inp.value.length);
  else inp.select();
  drawn = ''; // the tab is no longer as drawn
  let fin = false;
  const done = (save: boolean) => {
    // A redraw that carries the draft over moves it to a new input; this one is gone without a word.
    if (fin || inp.dataset.moving) return;
    fin = true;
    inp.dataset.done = '1'; // a redraw must not open it again
    const text = inp.value.trim();
    if (save && text && text !== c.text) void updateComment(c.id, text);
    else renderSide();
  };
  inp.addEventListener('keydown', k => {
    if (isEnter(k)) done(true);
    if (k.key === 'Escape') {
      k.stopPropagation();
      done(false);
    }
  });
  inp.addEventListener('blur', () => done(true));
}

export function focusCard(id: string): void {
  const card = $(`.card[data-cid="${CSS.escape(id)}"]`);
  if (card && !matchMedia('(max-width: 860px)').matches) card.scrollIntoView({ block: 'nearest' });
}

const busy = () =>
  toast(S.imp?.review ? Tf('The agent is reviewing the change in {p}; undo or redo when it is done', 'agent 正在檢視 {p} 的改動，等它結束再撤銷或重做', { p: pageName(S.imp.review) }) : S.imp ? T('The agent is importing a document; undo or redo when it is done', 'agent 正在匯入文件，等它結束再撤銷或重做') : S.chat ? T('The agent is working on your message; undo or redo when it is done', 'agent 正在處理你的訊息，這一輪結束再撤銷或重做') : T('The agent is applying; undo or redo when the round ends', 'agent 套用中，這一輪結束再撤銷或重做'));

export async function undo(): Promise<void> {
  if (S.preview) return toast(T('Go back to the current version first', '先回到目前版本'));
  if (S.round || S.chat || S.imp) return busy();
  try {
    const r = await api<{ version: number }>('POST', 'api/undo');
    toast(T(`Undone · back to v${r.version}`, `已撤銷 · 回到 v${r.version}`));
    await hooks.reload();
  } catch {
    toast(T('Nothing to undo', '沒有可以撤銷的'));
  }
}

export async function redo(): Promise<void> {
  if (S.preview) return toast(T('Go back to the current version first', '先回到目前版本'));
  if (S.round || S.chat || S.imp) return busy();
  try {
    const r = await api<{ version: number }>('POST', 'api/redo');
    toast(T(`Redone · v${r.version}`, `已重做 · v${r.version}`));
    await hooks.reload();
  } catch {
    toast(T('Nothing to redo', '沒有可以重做的'));
  }
}

export function initSide(): void {
  $$('.tab').forEach(t => (t.onclick = () => setSide(t.dataset.tab as typeof UI.side)));
  const body = $('#sideBody');
  body.addEventListener('click', e => {
    const target = e.target as Element;
    const act = target.closest<HTMLElement>('[data-act]');
    if (act) return void (act.dataset.act === 'undo' ? undo() : redo());
    const del = target.closest<HTMLElement>('[data-del]');
    if (del) return void deleteComment(del.dataset.del!);
    const ed = target.closest<HTMLElement>('[data-edit]');
    if (ed) return startEdit(ed.dataset.edit!);
    if (target.closest('[data-ask]')) return setSide('discuss');
    if (target.closest('[data-points]')) return answerPoints();
    const j = target.closest<HTMLElement>('[data-jump]');
    if (j) {
      $$('.ch').forEach(b => b.classList.toggle('hit', b === j));
      if (j.dataset.kind === 'del') return toast(Tf('Removed: {w}', '已刪除：{w}', { w: j.querySelector('.w')?.textContent ?? '' }));
      return hooks.jumpTo(j.dataset.jump!);
    }
    if (target.closest('input')) return;
    const card = target.closest<HTMLElement>('.card');
    if (card) {
      const c = S.data?.doc.comments.find(x => x.id === card.dataset.cid);
      const t = c?.target[0] ? c.target[0] : card.dataset.qtarget;
      UI.focusComment = card.dataset.cid ?? null;
      $$('.card').forEach(k => k.classList.toggle('focus', k === card));
      if (t) hooks.jumpTo(t);
    }
  });
  body.addEventListener('mouseover', e => {
    const card = (e.target as Element).closest<HTMLElement>('.card');
    const c = card && S.data?.doc.comments.find(x => x.id === card.dataset.cid);
    const el = c?.target[0] ? findEl(curPane(), c.target[0]) : null;
    if (el) showHoverOn(el, true);
  });
  body.addEventListener('mouseleave', () => {
    if (!popOpen()) hideHover();
  });
}
