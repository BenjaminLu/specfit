// The Chat tab (spec §5.6), ported from the prototype's agent panel: the conversation
// (`chatHTML`), the composer with the view and the selected element as chips
// (`renderCtx`), the agent and model picker (`modelMenu`) and the suggestions. The
// prototype's simulated answers are gone: a message goes to the server, which runs the
// captain's agent CLI; the round streams back over SSE (main.ts) and its reply, with
// what it changed, comes back as a line of the conversation's log. A message sent meanwhile waits
// in a queue on the server, shown above the input; Stop ends the running one and holds the rest.

import type { ChatChange, ChatLine } from '../src/chat.ts';
import { foldChanges, labelsOf, type ChangeRow } from './chat-changes.ts';
import { numOf, targetLabel } from './comment-mode.ts';
import { getLang, T, Tf } from './i18n.ts';
import { install } from './discuss.ts';
import { isMarked, linesHTML, parseLine, permsHTML, stepsHTML, doneHTML, type Step } from './agent-steps.ts';
import { replyHTML } from './reply.ts';
import { KIND, renderSide, setSide, undo } from './side.ts';
import { api, counters, fullLabel, hooks, REG, S, SEEN, UI, VIEWS, viewName, viewOf, type ChatInfo, type DocView } from './state.ts';
import { $, composing, esc, isEnter, reduced, store, toast } from './util.ts';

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

let reads = 0;
let infos = 0;

/** The server's word on how chat runs and what waits. */
function takeInfo({ mode, canInstall, old, queue }: ChatInfo): void {
  const was = S.info;
  S.info = { mode, canInstall, ...(old ? { old } : {}), queue };
  if (!queue.held) elsewhere = false;
  if (was.canInstall && mode === 'session') toast(T('Installed: from the next message, this is one continuous conversation', '裝好了：從下一則訊息開始，就是一段連續的對話'), 'ok');
  if (UI.side !== 'chat') return;
  if (was.mode !== mode) renderSide();
  else renderCtx();
}

/** `chat:queue`. */
export function onChatInfo(i: ChatInfo): void {
  infos++;
  takeInfo(i);
}

/** Asks an api/chat route; what it says of the queue counts unless the stream, which tells of every change, spoke meanwhile. */
async function ask<A>(method: string, path: string, body?: unknown): Promise<A & ChatInfo> {
  const seen = infos;
  const r = await api<A & ChatInfo>(method, path, body);
  if (infos === seen) takeInfo(r);
  return r;
}

/** GET api/chat: the current conversation. */
export async function loadChat(): Promise<void> {
  const n = ++reads;
  try {
    const r = await ask<typeof S.log>('GET', 'api/chat');
    if (n !== reads) return; // a later read has more
    S.log = { conversation: r.conversation, lines: r.lines };
    if (UI.side === 'chat') renderSide();
  } catch (e) {
    toast(Tf('Could not read the conversation: {m}', '讀不到對話紀錄：{m}', { m: (e as Error).message }));
  }
}

const busy = () => !!(S.round || S.chat || S.imp);

/** The labels of the versions that replies changed, by version; null when one cannot be read. */
const past = new Map<number, Map<string, string> | null>();
let reading = false;
/** The labels in the version before `v`: what was removed is named from it. Read when first asked for, then drawn again. */
function labelsBefore(v: number): Map<string, string> | null {
  const h = S.data?.history ?? [];
  const at = h.findIndex(x => x.v === v);
  if (at < 1) return null;
  const before = h[at - 1]!.v;
  if (!past.has(before)) {
    past.set(before, null);
    wanted.push(before);
    void readPast();
  }
  return past.get(before)!;
}
const wanted: number[] = [];
async function readPast(): Promise<void> {
  if (reading) return;
  reading = true;
  for (let v = wanted.shift(); v !== undefined; v = wanted.shift()) {
    try {
      past.set(v, labelsOf((await api<DocView>('GET', `api/version/${v}`)).doc));
    } catch {
      // Not there any more: its elements are named by their ids.
    }
  }
  reading = false;
  if (UI.side === 'chat') renderSide();
}

function countWords(rows: ChangeRow[]): string {
  const n = (k: string) => rows.filter(c => c.kind === k).length;
  const parts = (
    [
      ['new', T('{n} added', '新增 {n}')],
      ['mod', T('{n} changed', '修改 {n}')],
      ['del', T('{n} removed', '刪除 {n}')],
    ] as const
  )
    .filter(([k]) => n(k))
    .map(([k, w]) => w.replace('{n}', String(n(k))));
  const co = rows.filter(c => c.collateral).length;
  return parts.join(T(', ', '、')) + (co ? T(` (${co} of them to keep the views consistent)`, `（其中 ${co} 處是為了保持一致連帶改的）`) : '');
}

/** What a reply changed, a line each; one whose element is still there jumps to it. `k`: the reply's place, so that a list opened stays open. */
function changeList(rows: ChangeRow[], changes: ChatChange[], before: Map<string, string> | null, k: number): string {
  const line = (r: ChangeRow) => {
    const view = viewName(viewOf(r.target));
    const name = r.block ?? (r.kind !== 'del' && REG.get(r.target)?.label) ?? null;
    const label = name ? `${view} · ${name}` : `${view} · ${before?.get(r.target) ?? SEEN.get(r.target)?.label ?? r.target.slice(r.target.indexOf('#') + 1)}`;
    const own = r.target.slice(0, r.target.indexOf('#') + 1);
    const to = r.kind === 'del' ? undefined : REG.has(r.target) ? r.target : r.block ? changes.find(c => c.target.startsWith(own) && REG.has(c.target))?.target : undefined;
    const what = `<i class="${r.kind}"></i><b class="${r.kind}">${KIND()[r.kind]}</b><span class="w" title="${esc(label)}">${esc(label)}</span>${
      r.parts && !r.block ? `<em>${T(`${r.parts} part${r.parts === 1 ? '' : 's'}`, `含 ${r.parts} 項`)}</em>` : ''
    }${r.collateral ? `<em>${T('Linked', '連帶')}</em>` : ''}`;
    return to ? `<button data-jump="${esc(to)}" data-kind="${r.kind}">${what}</button>` : `<div class="${r.kind}">${what}</div>`;
  };
  if (!rows.length) return '';
  // One more line is no longer than the line that would fold it.
  const top = rows.length > FOLD + 1 ? FOLD : rows.length;
  const rest = rows.slice(top);
  return `<div class="jl">${rows.slice(0, top).map(line).join('')}${
    rest.length ? `<details data-k="more${k}"><summary>${T(`${rest.length} more`, `還有 ${rest.length} 處`)}</summary>${rest.map(line).join('')}</details>` : ''
  }</div>`;
}
const FOLD = 8;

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
    const lead = T('The document went in as text, but the agent did not finish the diagrams. Press Run the import again to retry.', '文件已經以原文放進來，但 agent 沒有畫完圖。按「重新匯入」再試一次。');
    if (e.reason === 'notLoggedIn') return `${lead} ${Tf('{cli} is not logged in. Log in yourself in a terminal: {login}.', '{cli} 沒有登入。請自己在終端機登入：{login}。', { cli, login })}`;
    if (e.reason === 'stale') return `${lead} ${T('You changed design.md meanwhile: your edit is kept.', '你在這段時間改了 design.md：你的修改保留了。')}`;
    if (e.reason === 'gone') return failureHTML(e);
    if (e.reason === 'missingCli') return `${lead} ${Tf('{cli} was not found. Install it and log in ({login}), or set agent.command in {file}.', '找不到 {cli}。安裝後登入（{login}），或在 {file} 設定 agent.command。', { cli, login, file })}`;
    return `${lead} ${d}`;
  }
  switch (e.reason) {
    case 'stopped':
      return T('Stopped. Nothing of this reply was kept in the spec.', '停下來了。這一則回覆的改動都沒有留在設計裡。');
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
  return `<div class="msg-u">${l.target ? `<span class="ctx" title="${esc(l.target)}">📍 ${esc(ctxLabel(l.target))}</span>` : ''}${esc(l.text)}</div>`;
}

function agentHTML(l: ChatLine, k: number): string {
  const steps = l.steps ?? [];
  const head = steps.length
    ? `<details data-k="${k}"><summary>${esc(Tf('{m} · {n} steps', '{m} · {n} 個步驟', { m: modelLabel(l), n: steps.length }))}</summary>${linesHTML(steps)}</details>`
    : `<div class="who">${esc(modelLabel(l))}</div>`;
  if (l.error) {
    const c = S.data?.config;
    return `<div class="msg-a">${head}<div class="${l.error.reason === 'stopped' ? 'msg-stop' : 'msg-err'}">${failureHTML({ ...l.error, loginHint: c?.agent.loginHint ?? '', agent: c?.agentName ?? 'agent' }, l.kind === 'apply' ? 'apply' : 'chat')}</div></div>`;
  }
  const changes = l.changes ?? [];
  const before = l.version && (changes.length > 1 || changes.some(c => c.kind === 'del')) ? labelsBefore(l.version) : null;
  const rows = foldChanges(changes, before);
  let text: string;
  if (l.kind === 'apply') {
    const k = l.ids?.length ?? 0;
    text = esc(
      changes.length
        ? Tf('Applied {k} comment(s): {w}.', '套用了 {k} 則評論，{w}。', { k, w: countWords(rows) })
        : T('This round changed nothing.', '這一輪沒有改動。'),
    );
    if (l.asked) text += `<div class="muted small" style="margin-top:6px">${esc(T(`${l.asked} came back as questions — answer them in Discuss.`, `有 ${l.asked} 則評論我不確定意思，到「討論」分頁回答。`))}</div>`;
  } else {
    text = `<div class="reply">${replyHTML(l.text || (l.version ? '' : T('(no reply)', '（沒有回覆）')), l.links ?? [])}</div>`;
    if (l.version && changes.length) text += `<div class="muted small" style="margin-top:6px">${esc(Tf('Changed: {w}.', '改好了：{w}。', { w: countWords(rows) }))}</div>`;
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
  return `<div class="msg-a">${head}${text}${changeList(rows, changes, before, k)}${vrow}</div>`;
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
  // A larger change, with nothing selected: it goes through every view.
  out.push({ text: T('Add the error cases that are missing, in every view', '把缺的錯誤情況補進每一張圖'), sel: null });
  return out;
}

export function chatHTML(): string {
  const lines = S.log.lines;
  let s = `<div class="chat-head"><button class="model" data-chat="model" title="${esc(T('Pick the agent and the model', '選 agent 和模型'))}" aria-haspopup="menu" aria-expanded="${UI.modelOpen}">✳ <span class="ml">${esc(curAgent().label)}</span> <span class="muted">▾</span></button><span class="cli-note">${T('The CLI on your machine', '你機器上的 CLI')}</span>${UI.modelOpen ? modelMenu() : ''}<span class="sp"></span>${
    lines.length ? `<button class="lnk2" data-chat="new" title="${esc(T('Clear this conversation (the design does not change)', '清掉這段對話（設計不會變）'))}">＋ ${T('New chat', '新對話')}</button>` : ''
  }</div>`;
  if (!lines.length && !busy()) {
    const sugs = suggestions();
    return `${s}<div class="chat-empty"><b>${T('Just tell the agent.', '直接跟 agent 說。')}</b><br>${T(
      'Click an element in a diagram and it goes along with your message, so “add a retry here” is enough. Questions do not change the design; when you ask for a change, the diagrams redraw at once, green for added and amber for changed, and Undo takes it back.',
      '點一下圖上的元素，它會跟著訊息一起送出，所以「這裡加逾時重試」就夠了。問問題不會改設計；叫它改，圖會立刻重畫，綠色新增、黃色修改，不滿意按撤銷。',
    )}<br>${
      S.info.mode === 'session'
        ? T('Larger changes work too: with nothing selected, ask it to add, rename, remove or restructure anything.', '大改也可以：什麼都不用選，直接叫它新增、改名、刪除或重組。')
        : T('Larger changes work too: with nothing selected, ask for something new across every view.', '大改也可以：什麼都不用選，直接叫它在每張圖加上新的東西。')
    }<div class="sugs">${sugs
      .map((g, i) => `<button class="sug" data-chat="sug" data-i="${i}">${esc(g.text)}${g.sel ? `<small>📍 ${esc(fullLabel(g.sel))}</small>` : ''}</button>`)
      .join('')}</div></div>`;
  }
  lines.forEach((l, k) => (s += l.role === 'user' ? userHTML(l) : agentHTML(l, k)));
  if (busy() && lines.at(-1)?.role === 'user') {
    const all = (S.chat ?? S.round)?.lines ?? [];
    const live = all.filter(l => !isMarked(l)).at(-1) ?? '';
    s += `<div class="msg-a"><div class="working">${stopping() ? T('Stopping', '正在停止') : S.chat ? T('The agent is working', 'agent 正在處理') : T('The agent is applying the comments', 'agent 正在套用評論')}</div>${S.chat ? workHTML(all) : ''}<div class="live" id="liveLine">${esc(live)}</div></div>`;
  } else s += permsHTML('chat', false);
  return s;
}

/** The running turn's tool steps, the last one under way, with its answered cards and the ones that wait. */
function workHTML(lines: string[]): string {
  const steps: Step[] = [];
  let done = '';
  for (const l of lines) {
    const p = parseLine(l);
    if ('step' in p) steps.push(p.step);
    else if ('done' in p) done += doneHTML(p.done.answer !== 'deny', p.done.summary);
  }
  const waits = S.perms.some(p => p.panel === 'chat' && !p.answer && p.type === 'ask');
  return stepsHTML(steps, !waits) + done + permsHTML('chat', false);
}

/** The latest step of the round, in the working turn. */
export function liveLine(l: string): void {
  if (isMarked(l)) {
    if (UI.side === 'chat') renderSide();
    return;
  }
  const el = document.getElementById('liveLine');
  if (!el || el.textContent === l) return;
  el.textContent = l;
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
}

/* ---------- the composer ---------- */

/** The running message that Stop was pressed for, by when it started. */
let stopped: string | null = null;
const stopping = () => !!S.chat && S.chat.at === stopped;

/** Whether the design, as the page has it, has the element. */
const there = (t: string) => !!document.querySelector(`#panes [data-eid="${CSS.escape(t)}"]`);
/** The selected element went with a change that was kept; in a preview it may come back. */
const gone = () => !!UI.sel && !S.live && !S.preview && !there(UI.sel);

export function renderCtx(): void {
  const box = document.getElementById('ctxChips');
  if (!box) return;
  renderWait();
  let s = `<span class="cchip view" title="${esc(T('The view you are on goes along', '目前的視圖會跟著送出'))}"><span>${esc(T('View', '視圖'))} · ${esc(viewName(UI.view))}</span></span>`;
  if (UI.sel) {
    const off = gone();
    s += `<span class="cchip sel${off ? ' gone' : ''}" title="${esc(off ? T('No longer in the design, so it does not go along', '設計裡已經沒有了，不會跟著送出') : fullLabel(UI.sel))}"><span>📍 ${esc(fullLabel(UI.sel))}</span>${
      off ? `<em>${T('Removed', '已刪除')}</em>` : ''
    }<button data-chat="unsel" aria-label="${esc(T('Leave this element out', '不帶這個元素'))}">×</button></span>`;
  } else s += `<span class="cchip hint">${T('Click an element to bring it along; press C to circle several', '點圖上的元素帶進訊息；按 C 可圈選多個')}</span>`;
  box.innerHTML = s;
  const input = $<HTMLTextAreaElement>('#chatIn');
  $<HTMLButtonElement>('#chatSend').disabled = !!S.preview || !input.value.trim();
  const stop = $<HTMLButtonElement>('#chatStop');
  stop.hidden = !S.chat;
  stop.disabled = stopping();
  input.placeholder = S.preview
    ? T('Previewing an old version: read-only', '預覽舊版本中，是唯讀的')
    : busy()
      ? T('Keep typing; it waits its turn…', '可以繼續打，會排隊送出…')
      : T('Ask the agent, or tell it what to change…', '問 agent，或叫它改設計…');
}

/** Between the last reply and the input: the install offer, and what waits. */
function renderWait(): void {
  const box = $('#chatWait');
  const { items, held, cleared } = S.info.queue;
  const s = installHTML() + (held ? heldHTML() : '') + queueHTML(items) + (cleared ? `<div class="cw-note">${esc(T(`The new chat dropped ${cleared} waiting message${cleared === 1 ? '' : 's'}.`, `開新對話時，丟掉了 ${cleared} 則還在等的訊息。`))}</div>` : '');
  if (box.dataset.html === s) return;
  const body = $('#sideBody');
  const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
  const list = box.querySelector('ol')?.scrollTop ?? 0;
  const focus = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
  box.dataset.html = s;
  box.hidden = !s;
  box.innerHTML = s;
  const ol = box.querySelector('ol');
  if (ol) ol.scrollTop = list;
  if (atEnd) body.scrollTop = body.scrollHeight;
  if (focus) (box.querySelector<HTMLElement>(`[data-chat="${focus.chat}"]${focus.id ? `[data-id="${CSS.escape(focus.id)}"]` : ''}`) ?? box.querySelector<HTMLElement>('[data-chat="unqueue"]') ?? $<HTMLElement>('#chatIn')).focus();
}

/** Another Specfit had the design when the last message was to start: the message is back in the queue, and no reply says why. */
let elsewhere = false;
export function chatFailed(reason: string): void {
  elsewhere = reason === 'busy';
}

function heldHTML(): string {
  const why = S.log.lines.at(-1)?.error?.reason;
  const text =
    elsewhere && !S.chat
      ? T('Another Specfit was using this design, so these wait for you.', '另一個 Specfit 正在用這份設計，所以這些先等著。')
      : S.chat || why === 'stopped'
      ? T('You stopped the agent, so these wait for you.', '你停下了 agent，所以這些先等著。')
      : why
        ? T('The last message failed, so these wait for you.', '上一則沒有成功，所以這些先等著。')
        : T('These wait for you.', '這些在等你決定。');
  return `<div class="cw-held"><span>${text}</span><button class="btn sm" data-chat="resume">${T('Continue', '繼續')}</button></div>`;
}

function queueHTML(items: ChatInfo['queue']['items']): string {
  if (!items.length) return '';
  return `<div class="cw-h">${T('Waiting', '排隊中')} · ${items.length}</div><ol>${items
    .map(
      m =>
        `<li><div class="w" title="${esc(m.text)}">${m.target ? `<span class="ctx">📍 ${esc(ctxLabel(m.target))}</span>` : ''}<span class="t">${esc(m.text)}</span></div><button data-chat="unqueue" data-id="${esc(m.id)}" aria-label="${esc(Tf('Remove: {m}', '移除：{m}', { m: m.text }))}" title="${esc(T('Remove from the queue', '從排隊移除'))}">×</button></li>`,
    )
    .join('')}</ol>`;
}

const OFFER = 'sf-chat-install';
/** The offer after an install from before the browser: closing the first offer did not close this one. */
const OLD_OFFER = 'sf-chat-install-browser';
const offerKey = () => (S.info.old ? OLD_OFFER : OFFER);
/** Claude Code without its SDK: chat works, and could be one conversation. Offered until it is closed. */
function installHTML(): string {
  if (S.info.mode !== 'round' || !S.info.canInstall || store.get(offerKey()) === 'off') return '';
  const d = S.disc;
  if (d?.state === 'absent' && d.busy) return `<div class="cw-offer"><span>${T('Installing…', '安裝中…')} <span class="mono">${esc(d.live ?? '')}</span></span></div>`;
  const failed = d?.error?.reason === 'install' ? d.error.detail : null;
  return `<div class="cw-offer"><span${failed ? ` title="${esc(failed)}"` : ''}>${
    failed
      ? T('The install did not finish. Chat works as before.', '沒有安裝完成，對話照常可以用。')
      : S.info.old
        ? T('The agent can now read pages in your own Chrome (Confluence, private GitHub). This needs chrome-devtools-mcp (11 MB) beside the Agent SDK you installed.', 'agent 現在可以用你自己的 Chrome 讀網頁（Confluence、私有 GitHub）。需要在已裝的 Agent SDK 旁邊加裝 chrome-devtools-mcp（11 MB）。')
        : T('One continuous conversation: faster follow-ups, and it may restructure. Installs the Agent SDK and a browser tool (79 MB).', '讓對話連續不斷：追問更快，也能重組設計。會安裝 Agent SDK 和瀏覽器工具（79 MB）。')
  }</span><button class="btn sm" data-chat="install">${failed ? T('Try again', '再試一次') : T('Install', '安裝')}</button><button class="x" data-chat="nooffer" aria-label="${esc(T('Do not offer this again', '不要再提示'))}" title="${esc(T('Do not offer this again', '不要再提示'))}">×</button></div>`;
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

/** Messages go out one after another, so they arrive in the order they were typed. */
let sends: Promise<void> = Promise.resolve();

/** Several elements travel space-separated, as in a comment marker. */
const ctxLabel = (target: string) => targetLabel(target.split(' '));

/** Sends `raw` about the selected element, or about `about`; `typed`: it is what the input holds, so the input empties. */
function sendChat(raw: string, typed = true, about?: string[]): void {
  const text = raw.trim();
  if (!text) return;
  if (S.preview) return toast(T('Previewing is read-only; go back to the current version first', '預覽中是唯讀的，先回到目前版本'));
  const target = about?.length ? about.join(' ') : UI.sel && !gone() ? UI.sel : undefined;
  const view = VIEWS.find(v => v.id === UI.view)!.hash;
  if (typed) {
    $<HTMLTextAreaElement>('#chatIn').value = '';
    autosize();
    renderCtx();
  }
  sends = sends.then(() => post({ text, target, view }));
}

async function post(m: { text: string; target?: string; view: string }): Promise<void> {
  const seen = counters.events;
  try {
    const r = await ask<{ conversation: string; at: string; known: string[]; queued: unknown }>('POST', 'api/chat', { ...m, lang: getLang() });
    // The stream usually says so first; a round that already ended must not come back.
    if (!r.queued && counters.events === seen) {
      hooks.beginChat({ ...m, conversation: r.conversation, at: r.at, known: r.known, lines: [] });
      await loadChat();
    }
  } catch (e) {
    // It goes back into the input, before whatever was typed since.
    const input = $<HTMLTextAreaElement>('#chatIn');
    input.value = input.value.trim() ? `${m.text}\n${input.value}` : m.text;
    autosize();
    renderCtx();
    toast(Tf('Not sent: {m}', '沒有送出：{m}', { m: (e as Error).message }));
  }
}

/** Ends the running message. `at` names it, so a Stop that comes late cannot end the next one. */
async function stopChat(): Promise<void> {
  if (!S.chat || stopping()) return;
  const at = (stopped = S.chat.at);
  renderSide();
  try {
    await ask('POST', 'api/chat/stop', { at });
  } catch (e) {
    stopped = null;
    if (UI.side === 'chat') renderSide();
    toast(Tf('Not stopped: {m}', '沒有停下來：{m}', { m: (e as Error).message }));
  }
}

async function queueDo(method: string, path: string): Promise<void> {
  try {
    await ask(method, path);
  } catch (e) {
    toast(Tf('That did not work: {m}', '沒有成功：{m}', { m: (e as Error).message }));
    await loadChat();
  }
}

/** From a popover on the diagram: the question goes to Chat, about what was circled. */
function askAgent(targets: string[], text: string): void {
  if (UI.side !== 'chat') openChat(false);
  sendChat(text, false, targets);
}

export function initChat(): void {
  hooks.askAgent = askAgent;
  const input = $<HTMLTextAreaElement>('#chatIn');
  input.addEventListener('input', () => {
    autosize();
    renderCtx();
  });
  input.addEventListener('keydown', e => {
    if (isEnter(e) && !e.shiftKey) {
      e.preventDefault();
      sendChat(input.value);
    } else if (e.key === 'Escape' && !composing(e) && !input.value && S.chat && !stopping()) {
      e.stopPropagation();
      void stopChat();
    }
  });
  $('#chatSend').onclick = () => sendChat(input.value);
  $('#chatStop').onclick = () => {
    void stopChat();
    input.focus({ preventScroll: phone() });
  };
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
      void ask<{ conversation: string }>('POST', 'api/chat/new')
        .then(r => {
          reads++;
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
    else if (a === 'resume') void queueDo('POST', 'api/chat/queue/resume');
    else if (a === 'unqueue') void queueDo('DELETE', `api/chat/queue/${encodeURIComponent(b.dataset.id!)}`);
    else if (a === 'install') void install();
    else if (a === 'nooffer') {
      store.set(offerKey(), 'off');
      renderCtx();
    }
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
      sendChat(g.text, false);
    }
  });
  document.addEventListener('click', e => {
    if (UI.modelOpen && !(e.target as Element).closest('.chat-head')) {
      UI.modelOpen = false;
      if (UI.side === 'chat') renderSide();
    }
  });
}
