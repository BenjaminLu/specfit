// A design written from a PRD, before it has a design: the side panel's card. First "Which part is
// yours?": the pieces the agent saw in the PRD (src/scope.ts) to tick, and a note; then, while
// the agent writes the design for that part (src/generate.ts), what it is doing. Once written,
// Discuss opens on a short card saying how to go on. The draft (ticks and note) survives redraws.

import { looseHeading } from '../src/parse/heading.ts';
import { T, Tf } from './i18n.ts';
import { blockHTML, inlineHTML } from './markdown.ts';
import { api, S, UI, type PrdView } from './state.ts';
import { $, esc, toast } from './util.ts';

const draft = { picked: new Set<string>(), note: '', from: '' };
let asked = false;
/** Why the last request for the pieces was refused (busy, a broken config): the page's own error, not the agent's. */
let refused: string | null = null;
let sending = false;

/** The card shows instead of the side's tab body: a PRD design not yet written, unless the captain is in Chat. */
/** A PRD design with no design written yet (a regenerate keeps the one there on view). */
export const noDesignYet = (p: PrdView | null | undefined): boolean => !!p && p.stage !== 'designed' && p.generated === null;

export const scopeCardShown = (): boolean => !!S.data?.prd && S.data.prd.stage !== 'designed' && UI.side !== 'chat' && !S.preview;

/** The header's second line for a PRD design; null for any other. */
export function prdSubtitle(): string | null {
  const p = S.data?.prd;
  if (!p) return null;
  if (p.stage === 'scope') return T('PRD · no design yet', 'PRD · 還沒有 design');
  if (p.stage === 'generating' && p.generated !== null) return T('Writing the design again', '正在重新產生 design');
  if (p.stage === 'generating') return T('PRD · writing the design', 'PRD · 正在產生 design');
  return Tf('v{v} · written from the PRD', 'v{v} · 從 PRD 產生', { v: S.data!.version });
}

/** What Prose says where the design will be. */
export function prdPlaceholder(): string | null {
  const p = S.data?.prd;
  if (!noDesignYet(p)) return null;
  return p!.stage === 'generating'
    ? T('It shows here when it is written, all at once, with the five views drawn.', '寫好後會一次出現在這裡，並畫出五個視圖。')
    : T('Nothing here yet. Pick your part on the right, and the agent writes this design from the PRD.', '還沒有內容。在右邊選好你負責的範圍，agent 會依 PRD 寫出這份 design。');
}

/** The PRD itself, read-only, under the placeholder: headings, paragraphs, lists, tables and code as they are. */
export function prdSourceHTML(title: string): string {
  const p = S.data?.prd;
  if (!p || !noDesignYet(p) || !p.text) return '';
  let out = '';
  let chunk: string[] = [];
  let fence: string[] | null = null;
  let skippedTitle = false;
  const flush = () => {
    const t = chunk.join('\n').trim();
    if (t) out += `<div class="pp">${blockHTML(t)}</div>`;
    chunk = [];
  };
  for (const line of p.text.split('\n')) {
    if (fence) {
      if (/^\s*(```|~~~)/.test(line)) {
        out += `<pre class="prd-code">${esc(fence.join('\n'))}</pre>`;
        fence = null;
      } else fence.push(line);
      continue;
    }
    if (/^\s*(```|~~~)/.test(line)) {
      flush();
      fence = [];
      continue;
    }
    const h = looseHeading(line);
    if (h) {
      flush();
      if (h.marks === '#' && !skippedTitle && h.text.trim() === title.trim()) {
        skippedTitle = true;
        continue;
      }
      out += h.marks.length <= 2 ? `<h3>${inlineHTML(h.text)}</h3>` : `<h4>${inlineHTML(h.text)}</h4>`;
      continue;
    }
    if (!line.trim()) flush();
    else chunk.push(line);
  }
  if (fence) out += `<pre class="prd-code">${esc(fence.join('\n'))}</pre>`;
  flush();
  return `<section class="prd-src"><div class="prd-src-h mono">${esc(T('The PRD · read-only', 'PRD 原文 · 唯讀'))}</div>${out}</section>`;
}

const why = (p: PrdView) =>
  refused && !p.pieces && !p.proposing
    ? `<div class="sc-err" role="alert">${esc(refused)}</div>`
    : p.error ? `<div class="sc-err" role="alert">${esc(p.error.reason === 'notLoggedIn' ? T('The agent is not logged in.', 'agent 沒有登入。') : T('The agent could not do it.', 'agent 沒能完成。'))} <span class="muted">${esc(p.error.detail)}</span></div>` : '';

function scopeHTML(p: PrdView): string {
  const key = JSON.stringify([p.pieces, p.scope]);
  if (draft.from !== key) {
    draft.from = key;
    draft.picked = new Set(p.scope?.picked ?? []);
    if (p.scope) draft.note = p.scope.note;
  }
  const reading = p.proposing || (!p.pieces && !p.error && !refused);
  const pieces = (p.pieces ?? [])
    .map(
      x =>
        `<label class="sc-piece${draft.picked.has(x.id) ? ' on' : ''}"><input type="checkbox" data-piece="${esc(x.id)}"${draft.picked.has(x.id) ? ' checked' : ''}><div><b>${esc(x.title)}</b><div>${esc(x.summary)}</div></div></label>`,
    )
    .join('');
  return `<div class="sc-card" id="scopeCard">
  <div class="sc-kick">${T('Scope', 'Scope · 範圍')}</div>
  <h3>${esc(T('Which part is yours?', '哪幾塊是你負責的？'))}</h3>
  <p>${esc(
    reading
      ? T('The agent is reading the PRD…', 'Agent 正在讀 PRD…')
      : p.pieces
        ? T('The agent read the PRD and divided it into these pieces. Tick yours; the others go under “Depends on”.', 'Agent 讀完 PRD，拆成這幾塊。勾你要做的，其他的會寫進「Depends on」。')
        : T('Say in the note which part is yours, or ask the agent again.', '在補充裡寫你負責哪一塊，或請 agent 再拆一次。'),
  )}${reading ? ' <span class="sc-spin" aria-hidden="true"></span>' : ''}</p>
  ${why(p)}
  ${pieces}
  <label class="sc-label" for="scNote">${esc(T('Note (optional)', '補充（選填）'))}</label>
  <textarea id="scNote" rows="3">${esc(draft.note)}</textarea>
  <div class="sc-acts"><button class="sc-link" id="scAgain"${reading ? ' disabled' : ''}>${esc((p.error || refused) && !p.pieces ? T('Retry', 'Retry / 再試一次') : T('Not divided right? Ask again', 'Agent 沒拆對？重新拆'))}</button><button class="btn primary" id="scGo"${reading || sending ? ' disabled' : ''}>${esc(T('Write the design', 'Write the design / 產生 design'))}</button></div>
</div>
<div class="sc-after">${esc(T('To ask about the PRD first, ask the agent in Chat, then come back to tick.', '想先問 PRD 的內容，可以開對話問 agent，再回來勾。'))}</div>`;
}

function generatingHTML(p: PrdView): string {
  const picked = (p.pieces ?? []).filter(x => p.scope?.picked.includes(x.id)).map(x => x.title);
  const repos = S.data!.refs.repos.map(r => r.folder);
  const prds = Math.max(1, S.data!.refs.pages.filter(x => x.role === 'prd').length);
  return `<div class="sc-card"><div class="sc-kick">${T('Writing', 'Writing · 生成中')}</div><h3>${esc(T('Writing the design for your part', '依你選的範圍寫 design'))}</h3>
  <p>${picked.length ? `${esc(T('Scope: ', '範圍：'))}${esc(picked.join(T(', ', '、')))}。` : ''}${p.scope?.note ? `<br>${esc(T('Note: ', '補充：'))}${esc(p.scope.note)}` : ''}</p>
  <div class="sc-prog">
    <div class="ok">✓ ${esc(Tf('Read the PRD ({n})', '讀 PRD（{n} 份）', { n: prds }))}</div>
    ${repos.length ? `<div class="ok">✓ ${esc(Tf('Read the repos {r}', '讀倉庫 {r}', { r: repos.join(T(', ', '、')) }))}</div>` : ''}
    <div><span class="sc-spin" aria-hidden="true"></span> ${esc(T('Writing design.md: flows, ER, API…', '寫 design.md：流程、ER、API…'))}</div>
  </div></div>`;
}

export function scopeCardHTML(): string {
  const p = S.data!.prd!;
  return p.stage === 'generating' ? generatingHTML(p) : scopeHTML(p);
}

/** After the card is drawn: ask for the pieces once when there are none. */
export function afterScopeCard(): void {
  const p = S.data?.prd;
  if (p?.stage === 'scope' && !p.pieces && !p.proposing && !p.error && !asked) {
    asked = true;
    propose();
  }
}

let redrawCard: () => void = () => {};

function propose(): void {
  refused = null;
  void api('POST', 'api/prd/propose', { lang: document.documentElement.lang })
    .then(prd => {
      if (S.data && prd && typeof prd === 'object' && 'stage' in prd) S.data.prd = prd as PrdView;
      redrawCard();
    })
    .catch(err => {
      refused = (err as Error).message;
      redrawCard();
    });
}

async function go(): Promise<void> {
  if (sending) return;
  const picked = [...draft.picked];
  if (!picked.length && !draft.note.trim()) return toast(T('Tick a piece, or say in the note which part is yours.', '勾一塊，或在補充裡寫你負責哪一塊。'));
  sending = true;
  try {
    const prd = await api<PrdView>('POST', 'api/prd/scope', { picked, note: draft.note, lang: document.documentElement.lang });
    if (S.data) S.data.prd = prd;
  } catch (e) {
    toast((e as Error).message);
  } finally {
    sending = false;
  }
}

/** Wires the card's controls once, on the side body. */
export function initScopeCard(redraw: () => void): void {
  redrawCard = redraw;
  const body = $('#sideBody');
  body.addEventListener('change', e => {
    const box = (e.target as Element).closest<HTMLInputElement>('[data-piece]');
    if (!box) return;
    if (box.checked) draft.picked.add(box.dataset.piece!);
    else draft.picked.delete(box.dataset.piece!);
    box.closest('.sc-piece')?.classList.toggle('on', box.checked);
  });
  body.addEventListener('input', e => {
    if ((e.target as Element).id === 'scNote') draft.note = (e.target as HTMLTextAreaElement).value;
  });
  body.addEventListener('click', e => {
    const t = e.target as Element;
    if (t.closest('#scGo')) void go();
    else if (t.closest('#scAgain')) propose();
  });
}

/** The first thing Discuss shows right after the design was written. */
export function prdIntroHTML(): string {
  const p = S.data?.prd;
  if (!p || p.stage !== 'designed' || p.generated !== S.data!.version) return '';
  return `<div class="sc-card sc-intro"><div class="sc-kick">${T('Discuss', 'Discuss · 討論')}</div><h3>${esc(T('From here, iterate as usual', '接下來跟平常一樣迭代'))}</h3><p>${esc(
    T('The agent compared the design with the PRD; what is not settled waits below, one question at a time. You can also click an element to comment or ask the agent.', 'Agent 對照 PRD 找出還沒說清楚的地方，一題一題問你；你也可以點圖上的元素評論或問 agent。'),
  )}</p></div>`;
}
