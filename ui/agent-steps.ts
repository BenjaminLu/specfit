// What the Chat and Discuss agents do with Claude Code's own tools (src/agent-tools.ts), as the
// panels show it: a step line per call (`.tl .t`), a card for a call that waits for the person
// (`.perm`), one for a call auto mode refused, and the one line either becomes once answered.

import { getLang, T, Tf } from './i18n.ts';
import { api, S, UI, VIEWS, type PermItem } from './state.ts';
import { esc, toast } from './util.ts';

export interface Step {
  kind: string;
  summary: string;
  /** For a tool with no kind of its own ('other'): its name is the label. */
  tool?: string;
}

const STEP_MARK = '\uE000';
const DONE_MARK = '\uE001';

/** A chat progress line: a tool step, an answered ask, or the agent's text. */
export function parseLine(l: string): { step: Step } | { done: { answer: string; summary: string } } | { text: string } {
  const [mark, a, b] = [l[0], ...l.slice(1).split(l[0] ?? '', 2)];
  if (mark === STEP_MARK && b !== undefined) return { step: { kind: a!, summary: b } };
  if (mark === DONE_MARK && b !== undefined) return { done: { answer: a!, summary: b } };
  return { text: l };
}
export const isMarked = (l: string) => l[0] === STEP_MARK || l[0] === DONE_MARK;

const kindLabel = (kind: string) =>
  kind === 'web' ? T('Web', '網頁') : kind === 'read' ? T('Read', '讀檔') : kind === 'bash' ? 'Bash' : kind === 'browser' ? T('Browser', '瀏覽器') : kind;

/** The step lines; `running`: the last one is the call under way. */
export function stepsHTML(steps: Step[], running = false): string {
  if (!steps.length) return '';
  return `<div class="tl">${steps
    .map((s, i) => `<div class="t${running && i === steps.length - 1 ? ' run' : ''}"><b>${esc(kindLabel(s.kind === 'other' && s.tool ? s.tool : s.kind))}</b><span title="${esc(s.summary)}">${esc(s.summary)}</span></div>`)
    .join('')}</div>`;
}

/** An answered card, as one line. */
export const doneHTML = (allowed: boolean, summary: string) =>
  `<div class="perm done"><div class="ph">${allowed ? `✓ ${T('Allowed', '已允許')}` : `✕ ${T('Denied', '已拒絕')}`} · <i title="${esc(summary)}">${esc(summary)}</i></div></div>`;

/** Chat's progress lines: the steps in runs, the answered cards, and the agent's text as before. */
export function linesHTML(lines: string[]): string {
  let out = '';
  let run: Step[] = [];
  const flush = () => {
    out += stepsHTML(run);
    run = [];
  };
  for (const l of lines) {
    const p = parseLine(l);
    if ('step' in p) run.push(p.step);
    else {
      flush();
      out += 'done' in p ? doneHTML(p.done.answer !== 'deny', p.done.summary) : `<div class="stepl">${esc(p.text)}</div>`;
    }
  }
  flush();
  return out;
}

/** A rule as the button says it: `Bash(curl:*)` is "curl", `WebFetch(domain:x.com)` is "x.com"; any other as it is. */
export const ruleLabel = (rule: string) => /^Bash\(([^\s:()]+)(?::\*)?\)$/.exec(rule)?.[1] ?? /^WebFetch\(domain:([^)]+)\)$/.exec(rule)?.[1] ?? rule;

function cardHTML(p: PermItem): string {
  if (p.answer) return doneHTML(p.answer !== 'deny', p.summary);
  const btn = (answer: string, label: string, primary = false) =>
    `<button class="btn sm${primary ? ' primary' : ''}" data-perm="${answer}" data-id="${esc(p.id)}">${esc(label)}</button>`;
  if (p.notice === 'noShell') {
    return `<div class="perm denied" data-perm-id="${esc(p.id)}"><div class="ph">⛔ ${T('The agent has no shell', 'agent 沒有 shell')}</div><div class="why">${T(
      'The sandbox that keeps shell commands out of your designs is not available on this computer, so this conversation runs without a shell (Bash). Web search, web fetch and reading files still work.',
      '這台電腦沒有能把 shell 指令擋在設計資料夾外的 sandbox，所以這個對話不用 shell（Bash）。網頁搜尋、讀網頁和讀檔照常可用。',
    )}</div><div class="pa">${btn('deny', T('Dismiss', '關閉'))}</div></div>`;
  }
  if (p.notice === 'noBrowser') {
    return `<div class="perm denied" data-perm-id="${esc(p.id)}"><div class="ph">⛔ ${T('The agent has no browser', 'agent 沒有瀏覽器')}</div><div class="why">${esc(Tf(
      'Reading pages in your Chrome needs Node.js {v} on the PATH, and there is none here, so this conversation runs without the browser. Install Node.js (nodejs.org) and start a new conversation. Specfit itself still needs only Bun.',
      '用你的 Chrome 讀網頁需要 PATH 上有 Node.js {v}，這台電腦沒有，所以這個對話不用瀏覽器。安裝 Node.js（nodejs.org）後開新對話即可。Specfit 本身照樣只需要 Bun。',
      { v: T('20.19+, 22.12+ or 23+', '20.19+、22.12+ 或 23+') },
    ))}</div><div class="pa">${btn('deny', T('Dismiss', '關閉'))}</div></div>`;
  }
  if (p.type === 'denied') {
    return `<div class="perm denied" data-perm-id="${esc(p.id)}"><div class="ph">⛔ ${T('Auto mode blocked a call', 'auto mode 擋下了一個呼叫')} <i>· ${esc(kindLabel(p.kind === 'other' ? p.tool : p.kind))}</i></div><pre>${esc(p.detail)}</pre>${
      p.why ? `<div class="why">${esc(p.why)}</div>` : ''
    }${
      p.cut
        ? `<div class="why">${T('Too long to show in full, so it cannot be allowed from here.', '太長，無法完整顯示，所以不能從這裡允許。')}</div><div class="pa">${btn('deny', T('Dismiss', '關閉'))}</div>`
        : `<div class="pa">${btn('allow', T('Allow', '允許'), true)}</div>`
    }</div>`;
  }
  const browser = p.kind === 'browser';
  const head =
    p.tool === 'Bash'
      ? T('The agent wants to run a command', 'agent 要執行一個指令')
      : browser
        ? T('The agent wants to act in your Chrome', 'agent 要在你的 Chrome 裡操作')
        : Tf('The agent wants to use {t}', 'agent 要用 {t}', { t: p.tool });
  const who = browser ? T('Specfit asks for every action, with your logins', 'Specfit 每個操作都會問你，用的是你的登入') : T('auto mode asks you', 'auto mode 要你決定');
  return `<div class="perm" data-perm-id="${esc(p.id)}"><div class="ph">⚠ ${esc(head)} <i>· ${who}</i></div><pre>${esc(p.detail)}</pre>${
    p.why ? `<div class="why">${esc(p.why)}</div>` : ''
  }<div class="pa">${btn('allow', T('Allow', '允許'), true)}${
    p.session ? btn('session', Tf('Allow {x} for this conversation', '這個對話都允許 {x}', { x: ruleLabel(p.session) })) : ''
  }${btn('deny', T('Deny', '拒絕'))}</div></div>`;
}

/** A panel's cards, oldest first. `answered`: also those answered (Chat has them in its progress lines instead). */
export const permsHTML = (panel: 'chat' | 'discuss', answered = true) =>
  S.perms.filter(p => p.panel === panel && (answered || !p.answer)).map(cardHTML).join('');

/** Answers a card; the page shows it answered at once, and the server's word follows. */
async function answer(id: string, a: string): Promise<void> {
  const p = S.perms.find(x => x.id === id);
  if (!p || p.answer) return;
  p.answer = a as PermItem['answer'];
  redraw();
  try {
    const view = VIEWS.find(v => v.id === UI.view)?.hash;
    const r = await api<{ items: PermItem[] }>('POST', 'api/permission', { id, answer: a, lang: getLang(), ...(view ? { view } : {}) });
    S.perms = r.items;
  } catch (e) {
    delete p.answer;
    toast(Tf('Not sent: {m}', '沒有送出：{m}', { m: (e as Error).message }));
  }
  redraw();
}

let redraw = () => {};
/** The `permissions` event. */
export function onPerms(items: PermItem[]): void {
  S.perms = items;
  redraw();
}

export function initPerms(draw: () => void): void {
  redraw = draw;
  document.addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-perm]');
    if (b?.dataset.id) void answer(b.dataset.id, b.dataset.perm!);
  });
}
