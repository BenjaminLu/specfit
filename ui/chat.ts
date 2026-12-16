// The Chat tab (spec §5.6), ported from the prototype's agent panel: the conversation
// (`chatHTML`), the composer with the view and the selected element as chips
// (`renderCtx`), the agent and model picker (`modelMenu`) and the suggestions. The
// prototype's simulated answers are gone: a message goes to the server, which runs the
// captain's agent CLI; the round streams back over SSE (main.ts) and its reply, with
// what it changed, comes back as a line of the conversation's log.

import type { ChatChange, ChatLine } from '../src/chat.ts';
import { numOf } from './comment-mode.ts';
import { getLang, T, Tf } from './i18n.ts';
import { renderSide, setSide, undo } from './side.ts';
import { api, counters, fullLabel, hooks, REG, S, UI, VIEWS, viewName, viewOf, type DocView } from './state.ts';
import { $, esc, isEnter, reduced, toast } from './util.ts';

/* ---------- the agent and its model ---------- */

// The default models' notes, worded in the page's language (a note the captain wrote in specfit.json is shown as is).
const NOTES: Record<string, [string, string]> = {
  opus: ['Default, the most careful', '預設，最仔細'],
  sonnet: ['The quickest, for everyday changes', '最快，適合一般修改'],
  haiku: ['Light, for simple questions', '輕量，適合簡單問答'],
};
const noteOf = (m: { id: string; note: string }) => {
  const n = NOTES[m.id];
  return n && m.note === n[0] ? T(n[0], n[1]) : m.note;
};

/** The agent the page runs now: its name, the model it runs, and the two as the head shows them. */
export function curAgent(): { name: string; model: string | null; label: string; short: string } {
  const c = S.data?.config;
  const name = c?.agentName ?? 'agent';
  const m = c?.agent.models?.find(x => x.id === c.agent.model);
  return { name, model: m?.label ?? null, label: m ? `${name} · ${m.label}` : name, short: m ? m.label : name };
}

/** The model a log line ran with, as the page names it. */
function modelLabel(l: ChatLine): string {
  const c = S.data?.config;
  const m = l.model ? (c?.agent.models?.find(x => x.id === l.model)?.label ?? l.model) : null;
  if (m) return m;
  if (l.agent === 'claude') return 'Claude Code';
  if (l.agent === 'codex') return 'Codex';
  return l.agent ?? c?.agentName ?? 'agent';
}

function modelMenu(): string {
  const c = S.data?.config;
  if (!c) return '';
  const items = c.agents
    .map(a => {
      const models = a.models.length ? a.models : [{ id: '', label: T('Default model', '預設模型'), note: T("Uses the CLI's own setting", '用它自己的設定') }];
      return `<div class="mh">${esc(a.name)}</div>${models
        .map(m => {
          const on = c.cli === a.cli && (c.agent.model ?? '') === m.id;
          return `<button role="menuitemradio" aria-checked="${on}" data-chat="pick" data-cli="${esc(a.cli)}" data-model="${esc(m.id)}"><span class="ck">${on ? '✓' : ''}</span><b>${esc(m.label)}</b><small>${esc(noteOf(m))}</small></button>`;
        })
        .join('')}`;
    })
    .join('');
  return `<div class="mmenu" role="menu">${items}<div class="mf">${T('Chat and applying comments both use this; it is saved in specfit.json.', '對話和套用評論都用這個設定，存在 specfit.json。')}</div></div>`;
}

async function pickModel(cli: string, model: string): Promise<void> {
  UI.modelOpen = false;
  try {
    const { changed, file, ...config } = await api<DocView['config'] & { changed: string[]; file: string }>('PUT', 'api/config', { cli, model });
    if (S.data) S.data.config = config;
    renderSide();
    hooks.renderPill();
    // Name what was written, so a switch of CLI that dropped the design's own settings says so.
    const what = changed.map(c => (c.startsWith('-') ? Tf('removed {k}', '拿掉 {k}', { k: c.slice(1) }) : Tf('set {k}', '設定 {k}', { k: c }))).join(T(', ', '、'));
    toast(
      what
        ? Tf('Chat and applying comments now use {a} · {f}: {w}', '之後的對話和套用評論用 {a} · {f}：{w}', { a: curAgent().label, f: file, w: what })
        : Tf('Chat and applying comments now use {a}', '之後的對話和套用評論用 {a}', { a: curAgent().label }),
    );
  } catch (e) {
    renderSide();
    toast(Tf('Not changed: {m}', '沒有換成：{m}', { m: (e as Error).message }));
  }
}

/* ---------- the conversation ---------- */

/** GET api/chat: the current conversation. */
export async function loadChat(): Promise<void> {
  try {
    S.log = await api<typeof S.log>('GET', 'api/chat');
    if (UI.side === 'chat') renderSide();
  } catch (e) {
    toast(Tf('Could not read the conversation: {m}', '讀不到對話紀錄：{m}', { m: (e as Error).message }));
  }
}

const busy = () => !!(S.round || S.chat || S.imp);

function countWords(ch: ChatChange[]): string {
  const n = (k: string) => ch.filter(c => c.kind === k).length;
  const parts = (
    [
      ['new', T('{n} added', '新增 {n}')],
      ['mod', T('{n} changed', '修改 {n}')],
      ['del', T('{n} removed', '刪除 {n}')],
    ] as const
  )
    .filter(([k]) => n(k))
    .map(([k, w]) => w.replace('{n}', String(n(k))));
  const co = ch.filter(c => c.collateral).length;
  return parts.join(T(', ', '、')) + (co ? T(` (${co} of them to keep the views consistent)`, `（其中 ${co} 處是為了保持一致連帶改的）`) : '');
}

function jumpList(items: ChatChange[]): string {
  if (!items.length) return '';
  const more = items.length > 8 ? `<div class="muted small" style="padding-left:2px">${T(`${items.length - 8} more — see This round`, `還有 ${items.length - 8} 處，看「本輪改動」`)}</div>` : '';
  return `<div class="jl">${items
    .slice(0, 8)
    .map(j => `<button data-jump="${esc(j.target)}" data-kind="${esc(j.kind)}"><i class="${esc(j.kind)}"></i><span class="w">${esc(fullLabel(j.target))}</span>${j.collateral ? `<em>${T('Linked', '連帶')}</em>` : ''}</button>`)
    .join('')}</div>${more}`;
}

/** The reply as HTML: `code` spans, and targets that resolve as links to the element. */
export function replyHTML(text: string, links: string[]): string {
  const known = new Set(links);
  const re = /`([^`\n]+)`|(?<![\w-])((?:prose|flow|sequence|erd|openapi|scenario):[\w-]+#[\w.@:>-]+)/g;
  // Agents write a little Markdown: **bold** reads as bold, not as asterisks.
  const prose = (s: string) => esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index < last) continue; // inside an echo already dropped
    const code = m[1];
    let t = code ?? m[2]!;
    let tail = '';
    if (code === undefined) {
      while (!known.has(t) && /[.:@>-]$/.test(t)) {
        tail = t.slice(-1) + tail;
        t = t.slice(0, -1);
      }
    }
    let before = text.slice(last, m.index);
    let end = m.index + m[0].length;
    if (known.has(t)) {
      const label = REG.get(t)?.label ?? t;
      const l = quote(label);
      // The link shows the element's label, so a label the agent wrote beside it would read twice:
      // "`flow:x#submit` (Submit)" and "`POST /bookings` (`openapi:api#postBookings`)", also in full-width brackets, both become one link.
      const after = tail ? null : new RegExp(`^\\s*[（(]\\s*\`?${l}\`?\\s*[)）]`).exec(text.slice(end));
      const lead = new RegExp(`\`?${l}\`?\\s*[（(]\\s*$`).exec(before);
      const close = !tail && lead ? /^\s*[)）]/.exec(text.slice(end)) : null;
      if (after) end += after[0].length;
      else if (lead && close) {
        before = before.slice(0, lead.index);
        end += close[0].length;
      }
      out += `${prose(before)}<button class="tlink" data-jump="${esc(t)}" title="${esc(fullLabel(t))}">${esc(label)}</button>${esc(tail)}`;
    } else {
      // `POST /bookings`(`openapi:api#postBookings`): a code span that is the label of the target right after it.
      const next = code !== undefined ? /^\s*[（(]\s*(`?)((?:prose|flow|sequence|erd|openapi|scenario):[\w-]+#[\w.@:>-]+)\1\s*[)）]/.exec(text.slice(end)) : null;
      const n = next?.[2];
      if (n && known.has(n) && (REG.get(n)?.label ?? n) === code) {
        out += `${prose(before)}<button class="tlink" data-jump="${esc(n)}" title="${esc(fullLabel(n))}">${esc(code)}</button>`;
        end += next![0].length;
      } else out += prose(before) + (code !== undefined ? `<code>${esc(code)}</code>` : esc(m[0]));
    }
    last = end;
  }
  return out + prose(text.slice(last));
}

export interface RoundFailure {
  reason: string;
  detail: string;
  loginHint: string;
  agent: string;
}

/**
 * Why a round failed, in words; `chat` rounds are retried by sending again, apply rounds by ⇧A. An import's
 * agent stage leaves the converted text, so its message says so first.
 */
export function failureHTML(e: RoundFailure, kind: 'apply' | 'chat' | 'import' = 'apply'): string {
  const d = `<span class="detail">${esc(e.detail)}</span>`;
  const cli = esc(e.agent);
  const login = `<code>${esc(e.loginHint)}</code>`;
  const file = esc(S.data?.config.sharedFile ?? 'specfit.json');
  if (kind === 'import') {
    const lead = T('The document went in as text, but the agent did not finish the diagrams. Drop the file again to retry.', '文件已經以原文放進來，但 agent 沒有畫完圖。再拖一次檔案就會重試。');
    if (e.reason === 'notLoggedIn') return `${lead} ${Tf('{cli} is not logged in. Log in yourself in a terminal: {login}.', '{cli} 沒有登入。請自己在終端機登入：{login}。', { cli, login })}`;
    if (e.reason === 'stale') return `${lead} ${T('You changed design.md meanwhile: your edit is kept.', '你在這段時間改了 design.md：你的修改保留了。')}`;
    if (e.reason === 'gone') return failureHTML(e);
    if (e.reason === 'missingCli') return `${lead} ${Tf('{cli} was not found. Install it and log in ({login}), or set agent.command in {file}.', '找不到 {cli}。安裝後登入（{login}），或在 {file} 設定 agent.command。', { cli, login, file })}`;
    return `${lead} ${d}`;
  }
  switch (e.reason) {
    case 'stale':
      return kind === 'chat'
        ? T("You changed design.md during the round: your edit is kept, and the agent's changes were set aside. Send the message again to run it on your version.", '你在這一輪進行中改了 design.md：你的修改保留了，agent 這一輪的改動沒有用。再送一次訊息，就會在你的版本上重來。')
        : T(
            "You changed design.md during the round: your edit is kept, and the agent's changes were set aside. The comments are open again; press ⇧A to run them on your version.",
            '你在這一輪進行中改了 design.md：你的修改保留了，agent 這一輪的改動沒有用。評論回到待套用，按 ⇧A 在你的版本上重跑。',
          );
    case 'notLoggedIn':
      return kind === 'chat'
        ? Tf('{cli} is not logged in. Log in yourself in a terminal: {login}, then send the message again.', '{cli} 沒有登入。請自己在終端機登入：{login}，再送一次訊息。', { cli, login })
        : Tf('{cli} is not logged in. Log in yourself in a terminal: {login}, then press ⇧A again.', '{cli} 沒有登入。請自己在終端機登入：{login}，再按一次 ⇧A。', { cli, login });
    case 'missingCli':
      return Tf('{cli} was not found. Install it and log in ({login}), or set agent.command in {file}.', '找不到 {cli}。安裝後登入（{login}），或在 {file} 設定 agent.command。', { cli, login, file });
    case 'timeout':
      return Tf('The agent took too long and was stopped; design.md is unchanged. {d}', 'agent 太久沒做完，已經停掉，design.md 沒變。{d}', { d });
    case 'contract':
      return Tf('The agent did not follow the rules, so the round was undone; design.md is unchanged. {d}', 'agent 沒照規則改，這一輪退回了，design.md 沒變。{d}', { d });
    case 'gone':
      return T('The design folder was deleted or replaced during the round, so its result was discarded.', '設計資料夾在這一輪進行中被刪除或換掉了，這一輪的結果已捨棄。');
    case 'busy':
      return Tf('Another Specfit process was using this design, so the round did not start; design.md is unchanged. {d}', '另一個 Specfit 程序正在用這份設計，這一輪沒有開始，design.md 沒變。{d}', { d });
    case 'agent':
      return Tf('The agent stopped with an error; design.md is unchanged. {d}', 'agent 中途出錯，design.md 沒變。{d}', { d });
    default:
      return Tf('Specfit hit an error and stopped the round; design.md is unchanged. {d}', 'Specfit 出錯，這一輪停了，design.md 沒變。{d}', { d });
  }
}

function userHTML(l: ChatLine): string {
  if (l.kind === 'apply') {
    const n = l.ids?.length ?? 0;
    const ctx = (l.ids ?? []).map(id => `#${numOf(id)}`).join(' ');
    return `<div class="msg-u apply">${ctx ? `<span class="ctx">${T('Comments', '評論')} ${esc(ctx)}</span>` : ''}${esc(T(`Apply ${n} comment${n === 1 ? '' : 's'}`, `套用 ${n} 則評論`))}</div>`;
  }
  return `<div class="msg-u">${l.target ? `<span class="ctx" title="${esc(l.target)}">📍 ${esc(fullLabel(l.target))}</span>` : ''}${esc(l.text)}</div>`;
}

function agentHTML(l: ChatLine, k: number): string {
  const steps = l.steps ?? [];
  const head = `<details data-k="${k}"><summary>${esc(Tf('{m} · {n} steps', '{m} · {n} 個步驟', { m: modelLabel(l), n: steps.length }))}</summary>${steps.map(s => `<div class="stepl">${esc(s)}</div>`).join('')}</details>`;
  if (l.error) {
    const c = S.data?.config;
    return `<div class="msg-a">${head}<div class="msg-err">${failureHTML({ ...l.error, loginHint: c?.agent.loginHint ?? '', agent: c?.agentName ?? 'agent' }, l.kind === 'apply' ? 'apply' : 'chat')}</div></div>`;
  }
  const changes = l.changes ?? [];
  let text: string;
  if (l.kind === 'apply') {
    const k = l.ids?.length ?? 0;
    text = esc(
      changes.length
        ? Tf('Applied {k} comment(s): {w}.', '套用了 {k} 則評論，{w}。', { k, w: countWords(changes) })
        : T('This round changed nothing.', '這一輪沒有改動。'),
    );
    if (l.asked) text += `<div class="muted small" style="margin-top:6px">${esc(T(`${l.asked} came back as questions — see Comments.`, `有 ${l.asked} 則評論我不確定意思，回寫成問題放在「評論」分頁。`))}</div>`;
  } else {
    text = `<div class="reply">${replyHTML(l.text || (l.version ? '' : T('(no reply)', '（沒有回覆）')), l.links ?? [])}</div>`;
    if (l.version && changes.length) text += `<div class="muted small" style="margin-top:6px">${esc(Tf('Changed: {w}.', '改好了：{w}。', { w: countWords(changes) }))}</div>`;
  }
  const d = S.data;
  const at = d ? d.history.findIndex(h => h.v === d.version) : -1;
  const latest = !!l.version && l.version === d?.version && at > 0 && !S.preview;
  const vrow = l.version
    ? `<div class="vrow"><span class="vchip">v${esc(l.version)}</span>${
        latest
          ? `<button class="btn sm" data-chat="undo">${T('Undo', '撤銷')} <kbd>Z</kbd></button><button class="btn sm" data-chat="changes">${T('See this round', '看本輪改動')}</button>`
          : ''
      }</div>`
    : '';
  return `<div class="msg-a">${head}${text}${jumpList(changes)}${vrow}</div>`;
}

/** Suggestions for an empty conversation, from the design itself. */
function suggestions(): { text: string; sel: string | null }[] {
  const doc = S.data?.doc;
  if (!doc) return [];
  const out: { text: string; sel: string | null }[] = [];
  const issue = S.data!.issues.find(i => !i.placeholderFor && REG.has(i.target));
  if (issue) out.push({ text: T('Fix the inconsistency here', '修掉這裡的不一致'), sel: issue.target });
  const op = [...REG.keys()].find(t => t.startsWith('openapi:') && !t.includes('@'));
  if (op) out.push({ text: T('What does this API touch?', '這支 API 牽動哪些地方？'), sel: op });
  const table = [...REG.keys()].find(t => t.startsWith('erd:') && !t.includes('.'));
  if (table) out.push({ text: T('What else uses this table?', '還有哪些地方用到這張表？'), sel: table });
  out.push({ text: T('Summarise this design', '摘要一下這份設計'), sel: null });
  return out;
}

export function chatHTML(): string {
  const lines = S.log.lines;
  let s = `<div class="chat-head"><button class="model" data-chat="model" title="${esc(T('Pick the agent and the model', '選 agent 和模型'))}" aria-haspopup="menu" aria-expanded="${UI.modelOpen}">✳ ${esc(curAgent().label)} <span class="muted">▾</span></button><span class="cli-note">${T('The CLI on your machine', '你機器上的 CLI')}</span>${UI.modelOpen ? modelMenu() : ''}<span class="sp"></span>${
    lines.length ? `<button class="lnk2" data-chat="new" title="${esc(T('Clear this conversation (the design does not change)', '清掉這段對話（設計不會變）'))}">＋ ${T('New chat', '新對話')}</button>` : ''
  }</div>`;
  if (!lines.length && !busy()) {
    const sugs = suggestions();
    return `${s}<div class="chat-empty"><b>${T('Just tell the agent.', '直接跟 agent 說。')}</b><br>${T(
      'Click an element in a diagram and it goes along with your message, so “add a retry here” is enough. Questions do not change the design; when you ask for a change, the diagrams redraw at once, green for added and amber for changed, and Undo takes it back.',
      '點一下圖上的元素，它會跟著訊息一起送出，所以「這裡加逾時重試」就夠了。問問題不會改設計；叫它改，圖會立刻重畫，綠色新增、黃色修改，不滿意按撤銷。',
    )}<div class="sugs">${sugs
      .map((g, i) => `<button class="sug" data-chat="sug" data-i="${i}">${esc(g.text)}${g.sel ? `<small>📍 ${esc(fullLabel(g.sel))}</small>` : ''}</button>`)
      .join('')}</div></div>`;
  }
  lines.forEach((l, k) => (s += l.role === 'user' ? userHTML(l) : agentHTML(l, k)));
  if (busy() && lines.at(-1)?.role === 'user') {
    const live = (S.chat ?? S.round)?.lines.at(-1) ?? '';
    s += `<div class="msg-a"><div class="working">${S.chat ? T('The agent is working', 'agent 正在處理') : T('The agent is applying the comments', 'agent 正在套用評論')}</div><div class="live" id="liveLine">${esc(live)}</div></div>`;
  }
  return s;
}

/** The latest step of the round, in the working turn. */
export function liveLine(l: string): void {
  const el = document.getElementById('liveLine');
  if (!el || el.textContent === l) return;
  el.textContent = l;
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
}

/* ---------- the composer ---------- */

export function renderCtx(): void {
  const box = document.getElementById('ctxChips');
  if (!box) return;
  let s = `<span class="cchip view" title="${esc(T('The view you are on goes along', '目前的視圖會跟著送出'))}"><span>${esc(T('View', '視圖'))} · ${esc(viewName(UI.view))}</span></span>`;
  if (UI.sel) s += `<span class="cchip sel" title="${esc(fullLabel(UI.sel))}"><span>📍 ${esc(fullLabel(UI.sel))}</span><button data-chat="unsel" aria-label="${esc(T('Leave this element out', '不帶這個元素'))}">×</button></span>`;
  else s += `<span class="cchip hint">${T('Click an element to bring it along', '點圖上的元素，帶進訊息')}</span>`;
  box.innerHTML = s;
  const input = $<HTMLTextAreaElement>('#chatIn');
  $<HTMLButtonElement>('#chatSend').disabled = busy() || !!S.preview || !input.value.trim();
  input.placeholder = S.preview
    ? T('Previewing an old version: read-only', '預覽舊版本中，是唯讀的')
    : S.round
      ? T('Applying comments…', '正在套用評論…')
      : S.chat
        ? T('The agent is replying…', 'agent 正在回覆…')
        : T('Ask the agent, or tell it what to change…', '問 agent，或叫它改設計…');
}

function autosize(): void {
  const ta = $<HTMLTextAreaElement>('#chatIn');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 132)}px`;
}

const phone = () => matchMedia('(max-width: 860px)').matches;

export function openChat(focus = true): void {
  hooks.setMax(false);
  UI.side = 'chat';
  renderSide();
  if (phone()) $('.side').scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });
  if (focus) setTimeout(() => $<HTMLTextAreaElement>('#chatIn').focus({ preventScroll: phone() }), 0);
}

async function sendChat(raw: string): Promise<void> {
  const text = raw.trim();
  if (!text) return;
  if (S.preview) return toast(T('Previewing is read-only; go back to the current version first', '預覽中是唯讀的，先回到目前版本'));
  if (busy()) return toast(T('The agent is still busy; send this when the round ends', 'agent 還在忙，這一輪結束再送'));
  const input = $<HTMLTextAreaElement>('#chatIn');
  const target = UI.sel ?? undefined;
  const view = VIEWS.find(v => v.id === UI.view)!.hash;
  input.value = '';
  autosize();
  const seen = counters.events;
  try {
    const r = await api<{ conversation: string; at: string; known: string[] }>('POST', 'api/chat', { text, target, view, lang: getLang() });
    // The stream usually says so first; a round that already ended must not come back.
    if (counters.events === seen) {
      hooks.beginChat({ text, target, view, conversation: r.conversation, at: r.at, known: r.known, lines: [] });
      await loadChat();
    }
  } catch (e) {
    if (!input.value) input.value = text;
    autosize();
    renderCtx();
    toast(Tf('Not sent: {m}', '沒有送出：{m}', { m: (e as Error).message }));
  }
}

export function initChat(): void {
  const input = $<HTMLTextAreaElement>('#chatIn');
  input.addEventListener('input', () => {
    autosize();
    renderCtx();
  });
  input.addEventListener('keydown', e => {
    if (isEnter(e) && !e.shiftKey) {
      e.preventDefault();
      void sendChat(input.value);
    }
  });
  $('#chatSend').onclick = () => void sendChat(input.value);
  $('.side').addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-chat]');
    if (!b) return;
    const a = b.dataset.chat;
    if (a === 'unsel') {
      UI.sel = null;
      hooks.markSel();
      renderCtx();
      input.focus();
    } else if (a === 'new') {
      if (busy()) return toast(T('The agent is still busy; start a new chat when the round ends', 'agent 還在忙，這一輪結束再開新對話'));
      void api<{ conversation: string }>('POST', 'api/chat/new')
        .then(r => {
          S.log = { conversation: r.conversation, lines: [] };
          renderSide();
          input.focus();
        })
        .catch(err => toast(Tf('No new chat: {m}', '沒有開成新對話：{m}', { m: (err as Error).message })));
    } else if (a === 'model') {
      UI.modelOpen = !UI.modelOpen;
      renderSide();
      if (UI.modelOpen) $('#sideBody').scrollTop = 0;
    } else if (a === 'pick') void pickModel(b.dataset.cli!, b.dataset.model!);
    else if (a === 'undo') void undo();
    else if (a === 'changes') setSide('changes');
    else if (a === 'sug') {
      const g = suggestions()[Number(b.dataset.i)];
      if (!g) return;
      if (g.sel) {
        UI.sel = g.sel;
        const v = viewOf(g.sel);
        if (v !== UI.view) hooks.switchView(v);
        hooks.markSel();
      }
      void sendChat(g.text);
    }
  });
  document.addEventListener('click', e => {
    if (UI.modelOpen && !(e.target as Element).closest('.chat-head')) {
      UI.modelOpen = false;
      if (UI.side === 'chat') renderSide();
    }
  });
}
