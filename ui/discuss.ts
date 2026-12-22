// The Discuss tab, ported from the prototype: the agent asks about what the design leaves open,
// round by round and one question at a time (`discussHTML`, with its buttons in `discussFootHTML`), and the decisions
// become comment drafts. The server owns the discussion (`S.disc`, GET api/discuss and the
// `discuss` event); what the person has picked or typed and not sent yet is kept here, by
// question, so a redraw never loses it. Nothing here changes the design before Add.
//
// While the middle has the whole window (UI.max), the question at hand is in a strip under it
// (`renderStrip`): another drawing of the same state, with the same handlers.

import { permsHTML, stepsHTML as toolStepsHTML } from './agent-steps.ts';
import type { DiscussState } from '../src/discuss/controller.ts';
import type { Answer, Decision, Discussion } from '../src/discuss/log.ts';
import { replyHTML } from './reply.ts';
import { popOpen } from './comment-mode.ts';
import { getLang, T, Tf } from './i18n.ts';
import { prdIntroHTML } from './scope-card.ts';
import { renderSide } from './side.ts';
import { loadAppendix } from './views/appendix.ts';
import { api, fullLabel, hooks, points, REG, S, SEEN, UI } from './state.ts';
import { $, $$, esc, isEnter, toast } from './util.ts';

/* ---------- what is not sent yet ---------- */

interface Mine {
  /** The option, with its label: a question asked again may use the same key for something else. */
  pick?: { key: string; label: string };
  byHand: boolean;
  own: string;
  skip: boolean;
  ask: string;
}
const mine = new Map<string, Mine>();
const my = (id: string): Mine => {
  let m = mine.get(id);
  if (!m) mine.set(id, (m = { byHand: false, own: '', skip: false, ask: '' }));
  return m;
};
/** The drafts' edited texts, and the ones deleted. */
const edits = new Map<string, string>();
const removed = new Set<string>();
/**
 * A reload (a change of language is one) keeps all of it, for this tab only: written when the
 * page goes, taken back when the discussion is first read.
 */
const keptAs = (d: Discussion) => `sf-discuss:${S.data!.name}:${d.id}`;
function keep(): void {
  const d = disc();
  if (!d || !(mine.size || edits.size || removed.size)) return;
  try {
    sessionStorage.setItem(keptAs(d), JSON.stringify({ mine: [...mine], edits: [...edits], removed: [...removed], drafts: d.drafts }));
  } catch {
    // blocked storage: a reload starts clean
  }
}
function restore(d: Discussion): void {
  try {
    const was = JSON.parse(sessionStorage.getItem(keptAs(d)) ?? 'null') as { mine: [string, Mine][]; edits: [string, string][]; removed: string[]; drafts: Discussion['drafts'] } | null;
    sessionStorage.removeItem(keptAs(d));
    if (!was) return;
    for (const [k, v] of was.mine) mine.set(k, v);
    // Drafts made again meanwhile may use the same ids for something else.
    if (JSON.stringify(was.drafts) !== JSON.stringify(d.drafts)) return;
    for (const [k, v] of was.edits) edits.set(k, v);
    for (const k of was.removed) removed.add(k);
  } catch {
    // blocked storage
  }
}
/** The person went back to the discussion from the drafts, or to the start screen from a discussion. */
let back = false;
let restart = false;
let listOpen: boolean | null = null;

/* ---------- where the discussion is ---------- */

/** One line about what the last action undid. */
let note = '';
let sending = false;
/** The round when the running turn began: once a newer one is there, its cards can be answered. Null when the page came in later. */
let from: number | null = null;
/** How much had been said when it began, so an older line does not read as the answer. */
let saidFrom: number | null = null;
/** Where the middle was when the person last acted here. */
let seat = '';
/** What the person opened: a question, a decision or a draft. */
let opened: { q?: string; targets: string[] } | null = null;
let hover: string[] | null = null;
/** The round was sent from the keyboard: the focus goes to the next one when it comes. */
let follow = false;
/** The talk about the question at hand is open. */
let talking = false;
/** The item of the agent's list that is open. */
let item: string | null = null;
/** The tab is being redrawn: a focus put back is not the person's. */
let drawing = false;
/** The strip is down to one line. */
let folded = false;
let composing = false;
let events = 0;

const disc = () => S.disc?.discussion ?? null;
const openOf = (d: Discussion | null) => d?.decisions.filter(x => x.status === 'open') ?? [];
/** The questions to answer one by one; and the agent's list, which waits until those are done. */
const asking = (d: Discussion | null) => openOf(d).filter(x => !x.planned);
const planned = (d: Discussion | null) => (asking(d).length ? [] : openOf(d));
const decided = (d: Discussion) => d.decisions.filter(x => x.status === 'decided');
const waiting = (d: Discussion) => decided(d).filter(x => !x.commentId && !x.settled).length;
const usable = () => !sending && !!S.disc && (!S.disc.busy || (from !== null && (disc()?.round ?? 0) > from));
/** In an old version or the agent's working copy, an element it lacks may well be in the design. */
const known = (t: string) => REG.has(t) || (!!(S.preview || S.live) && SEEN.has(t));
const phone = () => matchMedia('(max-width: 860px)').matches;
/** The questions are beside or under the middle, so it can follow them; on a phone they are further down the page. */
const beside = () => UI.max || !phone();
/** The question at hand: what the person turned to, else the first open one; in the agent's list, the item that is open. */
const atHand = () => {
  const open = asking(disc());
  return open.find(x => x.question.id === opened?.q) ?? open[0] ?? planned(disc()).find(x => x.question.id === item);
};
/** The one the strip shows: the list is only in the panel. */
const stripQ = () => asking(disc()).length ? atHand() : undefined;
/** The strip is there as long as the round is: to answer, or while the agent works on the next. */
const stripOn = () => UI.max && S.disc?.state === 'ready' && !restart && !(disc()?.drafts && !back) && !!disc() && (!!stripQ() || S.disc.busy || sending || !!S.disc.error);
const showing = () => UI.side === 'discuss' || stripOn();

/** The open points no question is out for and no decision is waiting to become a comment for. */
const unasked = (d: Discussion | null) => points().filter(p => !d?.decisions.some(x => x.question.id === p.id && (x.status === 'open' || (x.status === 'decided' && !x.commentId && !x.settled))));

/** Has the agent ask about the open points: in the discussion under way, else in a new one. */
export function answerPoints(): void {
  hooks.setSide('discuss');
  if (S.preview || S.disc?.state !== 'ready' || S.disc.busy || sending) return;
  const d = disc();
  if (!d || restart) return void act('start', { scope: null });
  if (unasked(d).length) void act('points');
}

/** Turns to the question about an open point, when it is out. */
export function showPoint(id: string): void {
  if (!openOf(disc()).some(x => x.question.id === id)) return;
  turnTo(id);
  renderSide();
}

/** The answer to send for a question, or null when there is none yet. */
function answerOf(x: Decision): Answer | null {
  const m = mine.get(x.question.id);
  if (!m) return null;
  if (m.skip) return { skip: true };
  if (m.byHand) return m.own.trim() ? { own: m.own.trim() } : null;
  return m.pick && x.question.options.some(o => o.key === m.pick!.key && o.label === m.pick!.label) ? { pick: m.pick.key } : null;
}
const answered = (x: Decision) =>
  x.answer && 'own' in x.answer ? x.answer.own : x.answer && 'pick' in x.answer ? (x.question.options.find(o => o.key === (x.answer as { pick: string }).pick)?.label ?? '') : '';

const where = () => {
  const p = $('#panes');
  return [UI.view, p.scrollTop, p.scrollLeft, UI.pinned, UI.zoom[UI.view]].join('|');
};
const typing = () => !!document.activeElement?.matches('input,textarea,[contenteditable="true"]');

/** Takes the server's word on the discussion; questions that are new here bring the middle to the first one. */
export function takeDiscuss(next: DiscussState): void {
  const prev = S.disc;
  const p = prev?.discussion ?? null;
  const d = next.discussion;
  const same = d?.id === p?.id;
  if (!same) {
    for (const x of [mine, edits, removed]) x.clear();
    from = saidFrom = prev ? 0 : null;
    back = restart = false;
    listOpen = null;
    opened = item = null;
    if (!prev && d) restore(d);
  } else if (next.busy && !prev?.busy) from = p?.round ?? null;
  S.disc = next;
  if (!next.busy) void loadAppendix();
  if (same && JSON.stringify(d?.drafts) !== JSON.stringify(p?.drafts)) {
    edits.clear();
    removed.clear();
    back = false;
    opened = null;
  }
  for (const x of d?.decisions ?? []) if (x.status !== 'open') mine.delete(x.question.id);
  const were = new Set(same ? openOf(p).map(x => x.question.id) : []);
  const open = asking(d);
  if (opened?.q && !openOf(d).some(x => x.question.id === opened!.q)) opened = null;
  if (item && !planned(d).some(x => x.question.id === item)) item = null;
  const list = planned(d);
  let listFocus = false;
  if (prev && list.length && !list.some(x => were.has(x.question.id))) {
    $('#discSay').textContent = T(`A list to look over: ${list.length}`, `一張清單等你看過，共 ${list.length} 項`);
    if (UI.max) toast(T('The rest is a list to accept · D opens it', '剩下的是一張清單，看過就好 · 按 D 打開'));
    else if (UI.side === 'discuss') $('#sideBody').scrollTop = 0;
    listFocus = follow && !UI.max;
    follow = false;
  }
  const first = open.find(x => !were.has(x.question.id));
  if (first && prev) {
    opened = { q: first.question.id, targets: first.question.targets };
    const n = open.filter(x => !were.has(x.question.id)).length;
    $('#discSay').textContent = `${T(`New questions: ${n}`, `新的問題 ${n} 題`)}${T(': ', '：')}${first.question.title}`;
  }
  if (UI.max && prev && same && !openOf(d).length && !next.busy && !next.error && !d?.drafts && (prev.busy || were.size)) toast(T('Nothing is left to ask · D opens the discussion', '都談完了 · 按 D 回到討論'));
  renderSide();
  if (!showing()) return;
  if (listFocus && document.activeElement === document.body) $('[data-disc="item"]')?.focus({ preventScroll: true });
  if (!first || !prev) return;
  const focus = follow;
  follow = false;
  if (typing()) return;
  if (focus && document.activeElement === document.body) $(`${UI.max ? '.dstrip' : '.side'} .dq-t[data-q="${CSS.escape(first.question.id)}"]`)?.focus({ preventScroll: true });
  const card = $(`.dq[data-q="${CSS.escape(first.question.id)}"]`);
  if (first === open[0]) $('#sideBody').scrollTop = 0;
  else if (beside()) card?.scrollIntoView({ block: 'nearest' });
  // The view stays when the person has gone to look at something else meanwhile.
  if (beside() && !S.preview && !UI.commenting && !popOpen() && where() === seat) look(first.question.targets);
}

export async function loadDiscuss(): Promise<void> {
  const seen = events;
  try {
    const s = await api<DiscussState>('GET', 'api/discuss');
    if (events === seen) takeDiscuss(s);
  } catch (e) {
    toast(Tf('Could not read the discussion: {m}', '讀不到討論：{m}', { m: (e as Error).message }));
  }
}

export function onDiscuss(s: DiscussState): void {
  events++;
  takeDiscuss(s);
}

/** Brings the middle to the first of `targets` that is there. */
function look(targets: string[]): void {
  const t = targets.find(x => REG.has(x));
  if (!t) return;
  hooks.clearRel();
  hooks.jumpTo(t);
}

/** The person acts on a question: the middle goes to what it is about, unless it was this one already. */
function turnTo(id: string): void {
  const q = disc()?.decisions.find(x => x.question.id === id)?.question;
  if (!q || opened?.q === id) return;
  opened = { q: id, targets: q.targets };
  if (beside() && !S.preview) look(q.targets);
  lightDiscuss();
}

/** Lights up what the person points at, else what they opened, else what the first open question is about. */
export function lightDiscuss(): void {
  if (!showing()) hover = null;
  const open = openOf(disc());
  const q = opened?.q ? open.find(x => x.question.id === opened!.q) : undefined;
  UI.lit = !showing() || restart ? [] : (hover ?? q?.question.targets ?? opened?.targets ?? (disc()?.drafts && !back ? [] : asking(disc())[0]?.question.targets) ?? []);
  hooks.renderLit();
}

/* ---------- what the person does ---------- */

/** What an action undid, beyond what its button says; '' when nothing. */
function undone(before: Discussion | null, next: Discussion | null, id?: string): string {
  if (!before || !next || before.id !== next.id) return '';
  const out: string[] = [];
  const was = before.decisions.find(x => x.question.id === id);
  if (was) {
    const b = was.question.title;
    const also = before.decisions.filter(x => x !== was && x.status !== 'open' && next.decisions.some(y => y.question.id === x.question.id && y.status === 'open')).map(x => x.question.title);
    out.push(
      also.length
        ? Tf('OK, reopening “{a}”. It decided “{b}”, so that is open again too.', '好，重談「{a}」。「{b}」是跟著它決定的，也先收回。', { a: b, b: also.join(T(', ', '、')) })
        : Tf('OK, reopening “{a}”.', '好，重談「{a}」。', { a: b }),
    );
    if (was.commentId) out.push(T('Its comment stays in the design.', '原本的評論還在設計裡。'));
  }
  if (before.drafts && !next.drafts) out.push(T('The comment drafts are dropped; make them again when you are done.', '評論草稿先收掉了，談完再整理一次。'));
  return out.join(T(' ', ''));
}

/** Posts an action that starts a turn (or the install); false when it was refused. */
async function act(path: string, data?: Record<string, unknown>): Promise<boolean> {
  if (sending) return false;
  const before = disc();
  const was = { from, saidFrom, seen: events };
  sending = true;
  note = '';
  seat = where();
  from = path === 'start' ? 0 : (before?.round ?? 0);
  saidFrom = path === 'start' ? 0 : (before?.said.length ?? 0);
  renderSide();
  try {
    const next = await api<DiscussState>('POST', `api/discuss/${path}`, { ...data, lang: getLang() });
    sending = false;
    note = undone(before, next.discussion, path === 'reopen' ? (data!.id as string) : undefined);
    // The stream usually says so first, and may be further on by now.
    if (events === was.seen) takeDiscuss(next);
    return true;
  } catch (e) {
    sending = false;
    ({ from, saidFrom } = was);
    toast(Tf('Not sent: {m}', '沒有送出：{m}', { m: (e as Error).message }));
    void loadDiscuss();
    return false;
  } finally {
    renderSide();
  }
}

/** Installs the Agent SDK, for Chat too. */
export const install = () => act('install');

/** `rest`: the items of the agent's list the person left as they are go as recommended. */
async function send(drafts = false, rest = false): Promise<void> {
  const d = disc();
  if (!d || !usable()) return;
  const answers = Object.fromEntries(openOf(d).flatMap(x => { const a = answerOf(x) ?? (rest && x.planned ? { pick: x.question.options[0]!.key } : null); return a ? [[x.question.id, a]] : []; }));
  if (Object.keys(answers).length && !(await act('answers', { round: d.round, answers, ...(drafts ? { drafts } : {}) }))) follow = false;
}

async function ask(id: string): Promise<void> {
  const m = my(id);
  const text = m.ask.trim();
  if (!text || !usable()) return;
  opened = { q: id, targets: [] };
  if (!(await act('ask', { question: id, text }))) return;
  m.ask = '';
  renderSide();
  if (!roomBeside()) $$('.dthread .dans').at(-1)?.scrollIntoView({ block: 'nearest' });
}

/** Answers given here that the agent does not have yet, skips aside. */
const unsent = (d: Discussion) => openOf(d).filter(x => { const a = answerOf(x); return a && !('skip' in a); }).length;

const kept = (d: Discussion) => d.drafts!.filter(x => !removed.has(x.id)).map(x => ({ id: x.id, text: (edits.get(x.id) ?? x.text).trim() })).filter(x => x.text);

async function confirm(): Promise<void> {
  const d = disc();
  if (!d?.drafts || sending) return;
  const drafts = kept(d);
  sending = true;
  renderSide();
  try {
    const { comments } = await api<{ comments: string[] }>('POST', 'api/discuss/confirm', { drafts });
    note = '';
    if (comments.length) {
      UI.side = 'comments';
      toast(Tf('Comments added: {n} · ⇧A applies them together', '加入 {n} 則評論 · 按 ⇧A 一次套用', { n: comments.length }), 'ok');
    }
    await Promise.all([hooks.reload(), loadDiscuss()]);
  } catch (e) {
    toast(Tf('Not added: {m}', '沒有加入：{m}', { m: (e as Error).message }));
  } finally {
    sending = false;
    renderSide();
  }
}

function click(b: HTMLElement, byKey = false): void {
  const a = b.dataset.disc!;
  const id = b.dataset.q ?? '';
  const d = disc();
  if (S.preview && a !== 'loc') return toast(T('You are previewing an old version. Go back to the current one to discuss', '預覽中不能討論，先回到目前版本'));
  switch (a) {
    case 'install':
    case 'retry':
      return void act(a);
    case 'stop':
      return void api('POST', 'api/discuss/stop').catch(e => toast((e as Error).message));
    case 'check':
      return void loadDiscuss();
    case 'points':
      return answerPoints();
    case 'deeper':
      return void act('deeper');
    case 'start':
      return void act('start', { scope: null });
    case 'startsel':
      return void act('start', { scope: UI.sel });
    case 'restart':
      restart = true;
      break;
    case 'resume':
      restart = false;
      break;
    case 'list':
      listOpen = !b.closest('details')!.open;
      return;
    case 'loc': {
      const draft = b.dataset.draftId ? d?.drafts?.find(x => x.id === b.dataset.draftId) : undefined;
      const x = d?.decisions.find(y => y.question.id === id);
      const targets = draft?.targets ?? x?.question.targets ?? [];
      opened = { ...(x?.status === 'open' ? { q: id } : {}), targets };
      hover = null;
      look(targets);
      return lightDiscuss();
    }
    case 'pick': {
      const o = d?.decisions.find(x => x.question.id === id)?.question.options.find(y => y.key === b.dataset.o);
      if (!o) return;
      turnTo(id);
      Object.assign(my(id), { pick: { key: o.key, label: o.label }, byHand: false, skip: false });
      break;
    }
    case 'prev':
    case 'next': {
      const open = asking(d);
      const to = open[open.indexOf(atHand()!) + (a === 'next' ? 1 : -1)];
      if (to) turnTo(to.question.id);
      break;
    }
    case 'item':
      item = item === id ? null : id;
      talking = false;
      if (item) {
        my(id).skip = false;
        turnTo(id);
      }
      break;
    case 'accept':
      return void send(true, true);
    case 'fold':
      folded = !folded;
      break;
    case 'skip':
      my(id).skip = true;
      if (planned(d).some(x => x.question.id === id)) {
        item = null;
        talking = false;
        break;
      }
      return goOn(byKey);
    case 'ask':
      talking = !talking;
      renderSide();
      return $<HTMLInputElement>(`[data-ask-about="${CSS.escape(id)}"]`)?.focus();
    case 'reopen':
      return void act('reopen', { id });
    case 'asksend':
      return void ask(id);
    case 'quick':
      my(id).ask = b.textContent!;
      return void ask(id);
    case 'go':
      return goOn(byKey);
    case 'draft':
      // What is decided here and not sent yet goes along.
      if (d && unsent(d)) return void send(true);
      if (!d?.drafts) return void act('drafts');
      back = false;
      $('#sideBody').scrollTop = 0;
      break;
    case 'back':
      back = true;
      opened = null;
      break;
    case 'rmdraft':
      removed.add(b.dataset.draftId!);
      break;
    case 'confirm':
      return void confirm();
  }
  renderSide();
}

/* ---------- the page ---------- */

/** Things already on the page: only what is new moves in. */
const shownOnce = new Set<string>();
const fresh = (key: string) => {
  if (shownOnce.has(key)) return '';
  shownOnce.add(key);
  return ' in';
};
const btn = (a: string, label: string, cls = 'btn', more = '') => `<button class="${cls}" data-disc="${a}" data-f="${a}" ${more}>${label}</button>`;
const said = (text: string) => `<div class="msg-a"><div class="reply">${replyHTML(text, [...REG.keys()])}</div></div>`;

/** Where it is in the spec, as a link; or that it is not there any more. */
function locHTML(targets: string[], data: string, key: string): string {
  const here = targets.filter(known);
  if (!here.length) return `<span class="dloc gone">${T('no longer in the design', '設計裡已經沒有了')}</span>`;
  const label = `${fullLabel(here[0]!)}${here.length > 1 ? ` +${here.length - 1}` : ''}`;
  return `<button class="dloc" data-disc="loc" ${data} data-f="${esc(key)}" title="${esc(`${T('Show this in the diagram', '在圖上看這個地方')} · ${here.map(fullLabel).join(' / ')}`)}">📍 ${esc(label)}</button>`;
}

function errorHTML(): string {
  const e = S.disc?.error;
  if (!e) return '';
  // Stopped by the person, or a session that went away: nothing is wrong, it just goes on from here.
  if (e.reason === 'stopped' || e.reason === 'gone')
    return `<div class="dsay">${T('Stopped. Everything you sent is kept.', '停下來了。你送出的都還在。')}</div><div class="dgo">${btn('retry', T('Continue', '繼續'), 'btn sm')}</div>`;
  const login = `<code>${esc(e.loginHint)}</code>`;
  const why = {
    login: Tf('Claude Code is not logged in. Log in yourself in a terminal: {login}, then try again.', 'Claude Code 沒有登入。請自己在終端機登入：{login}，再試一次。', { login }),
    missing: Tf('Claude Code did not start. Check that it is installed and logged in: {login}.', 'Claude Code 沒有啟動。確認它裝好也登入了：{login}。', { login }),
    timeout: T('The agent took too long and was stopped.', 'agent 太久沒有回應，已經停掉。'),
    agent: T('The agent stopped with an error.', 'agent 中途出錯。'),
    install: T('The install did not finish.', '沒有安裝完成。'),
    internal: T('Specfit hit an error.', 'Specfit 出錯了。'),
  }[e.reason];
  return `<div class="msg-a derr"><div class="msg-err">${why}${e.reason === 'install' ? '' : ` ${T('What you sent is kept.', '你送出的都還在。')}`}<span class="detail">${esc(e.detail)}</span></div></div>${
    e.reason === 'install' ? '' : `<div class="dgo">${btn('retry', T('Try again', '再試一次'), 'btn sm')}</div>`
  }`;
}

const working = (live?: string) => {
  const waits = S.perms.some(p => p.panel === 'discuss' && p.type === 'ask' && !p.answer);
  return `<div class="msg-a"><div class="working">${T('The agent is thinking', 'agent 在想')}</div>${toolStepsHTML(S.disc?.steps ?? [], !waits)}</div>${live ? said(live) : ''}`;
};
const ownLogin = () => T('It uses the Claude Code login already on this machine. No API key.', '用的是這台機器上 Claude Code 的登入，不需要 API key。');

function setupHTML(s: DiscussState): string {
  if (s.state === 'noCli') {
    return `<div class="chat-empty"><b>${T('Discuss needs Claude Code.', '討論需要 Claude Code。')}</b><br>${T('It is not on this machine’s PATH. Install it and log in, in a terminal:', '這台機器的 PATH 上找不到它。在終端機安裝並登入：')}<pre class="dcmd">curl -fsSL https://claude.ai/install.sh | bash
claude
/login</pre>${T('No API key is needed. Everything else in Specfit works without it.', '不需要 API key。沒有它，Specfit 的其他功能照常使用。')}<div class="dgo">${btn('check', T('Check again', '再檢查一次'))}</div></div>`;
  }
  return `<div class="chat-empty"><b>${T('One thing to install first.', '先裝一樣東西。')}</b><br>${
    s.old
      ? T(
          'The agent can now read pages in your own Chrome (Confluence, private GitHub). This needs chrome-devtools-mcp, about 11 MB, beside the Claude Agent SDK already in <code>.specfit/sdk</code>.',
          'agent 現在可以用你自己的 Chrome 讀網頁（Confluence、私有 GitHub）。需要在 <code>.specfit/sdk</code> 裡已有的 Claude Agent SDK 旁邊加裝 chrome-devtools-mcp，大約 11 MB。',
        )
      : T(
          'Discuss talks to the Claude Code on this machine through the Claude Agent SDK, with chrome-devtools-mcp for reading pages in your Chrome: about 79 MB, kept in your designs folder under <code>.specfit/sdk</code>, for every design.',
          '討論透過 Claude Agent SDK 和這台機器上的 Claude Code 對話，加上用你的 Chrome 讀網頁的 chrome-devtools-mcp：大約 79 MB，放在設計資料夾的 <code>.specfit/sdk</code>，所有設計共用一份。',
        )
  }<br>${ownLogin()}</div>${errorHTML()}${
    s.busy
      ? `<div class="msg-a"><div class="working">${T('Installing', '安裝中')}</div><div class="live">${esc(s.live ?? '')}</div></div>`
      : `<div class="dgo">${btn('install', T('Install', '安裝'), 'btn primary', sending ? 'disabled' : '')}</div>`
  }`;
}

function startHTML(): string {
  const v = S.data!;
  const left = disc() ? waiting(disc()!) : 0;
  const n = points().length;
  const off = sending ? ' disabled' : '';
  return `<div class="chat-empty"><b>${T('Talk it through before you change it.', '先談清楚，再動手改。')}</b><br>${T(
    'The agent reads the design and asks you about what is still open. Pick an answer, write your own, skip, or ask something back first. <b>Discussing never changes the design</b>; what you settle becomes comments for you to confirm.',
    'agent 會讀過設計，把還沒決定的事一題一題問你。你可以選、自己寫、跳過，或先反問。<b>討論不會改到設計</b>，談定的事最後整理成評論，由你確認。',
  )}<div class="sugs"><button class="sug" data-disc="start" data-f="start"${off}>${T('Discuss the whole design', '談整份設計')}<small>${n ? esc(T(`Starts with the ${n} open question${n === 1 ? '' : 's'}`, `先回答 ${n} 個待決定的問題`)) : `${esc(v.doc.title || v.name)} · v${v.version}`}</small></button>${
    UI.sel ? `<button class="sug" data-disc="startsel" data-f="startsel"${off}>${T('Only what I selected', '只談我選的地方')}<small>📍 ${esc(fullLabel(UI.sel))}</small></button>` : ''
  }${disc() ? `<button class="sug" data-disc="resume" data-f="resume">${T('Back to the discussion', '回到剛才的討論')}${left ? `<small>${esc(T(`${left} decided and not a comment yet; a new discussion sets them aside`, `${left} 件決定還沒變成評論，重新開始就不會帶過去`))}</small>` : ''}</button>` : ''}</div>${
    UI.sel ? '' : `<br>${T('Or click an element in the diagram first to discuss just that.', '也可以先在圖上點一個元素，只談那一塊。')}`
  }<br><br>${ownLogin()}</div>`;
}

/** What was asked about a question before answering it, and what came back. */
function talkHTML(d: Discussion, id: string): string {
  const lines = d.said.filter(x => x.question === id);
  return lines
    .map((l, i) => {
      if (l.role !== 'captain') return lines[i - 1]?.role === 'captain' ? '' : `<div class="dans">${said(l.text)}</div>`;
      const a = lines[i + 1]?.role === 'agent' ? lines[i + 1]!.text : undefined;
      const last = i === lines.length - 1;
      const rest = a !== undefined ? said(a) : !last ? '' : S.disc!.busy ? working(S.disc!.live) : S.disc!.error ? errorHTML() : btn('retry', T('Continue', '繼續'), 'lnk', sending ? 'disabled' : '');
      return `<div class="dans${fresh(`${d.id}/${id}/${i}`)}"><em>${esc(Tf('You asked: {q}', '你問：{q}', { q: l.text }))}</em>${rest}</div>`;
    })
    .join('');
}

/** The options and the field for one's own answer. */
function optionsHTML(x: Decision): string {
  const q = x.question;
  // In the list, the recommended option holds until the person says otherwise.
  const a = answerOf(x) ?? (x.planned && !mine.get(q.id)?.byHand ? { pick: q.options[0]!.key } : null);
  const id = esc(q.id);
  const byHand = !!a && 'own' in a;
  return `<div class="dopts" role="radiogroup" aria-label="${esc(q.question)}">${q.options
      .map(
        (o, i) =>
          `<button class="dopt" role="radio" aria-checked="${!!a && 'pick' in a && a.pick === o.key}" data-disc="pick" data-q="${id}" data-o="${esc(o.key)}" data-f="${esc(`pick/${q.id}/${o.key}`)}"><i></i><b>${esc(o.label)}${i ? '' : `<span class="drec${x.advised ? ' new' : ''}">${x.advised ? T('Suggested after the talk', '討論後改建議這個') : T('Suggested', '建議')}</span>`}</b>${o.cost ? `<small class="gain">${esc(o.consequence)}</small><small class="cost">${esc(o.cost)}</small>` : `<small>${esc(o.consequence)}</small>`}</button>`,
      )
      .join('')}
      <label class="dopt own${byHand ? ' on' : ''}"><i></i><input data-own="${id}" data-f="${esc(`own/${q.id}`)}" value="${esc(mine.get(q.id)?.own ?? '')}" placeholder="${esc(T('None of these. My own answer…', '都不是，我自己寫…'))}" aria-label="${esc(T('Write your own answer', '自己寫答案'))}"></label></div>`;
}

function questionHTML(d: Discussion, x: Decision): string {
  const q = x.question;
  const m = mine.get(q.id);
  const a = answerOf(x);
  const id = esc(q.id);
  const skip = !!m?.skip;
  const off = usable() ? '' : ' disabled';
  return `<div class="dq${a && !skip ? ' done' : ''}${skip ? ' skip' : ''}${fresh(`${d.id}/${q.id}/${q.question}`)}" data-q="${id}">${locHTML(q.targets, `data-q="${id}"`, `loc/${q.id}`)}<p class="dwhy">${esc(q.why)}</p><button class="dq-t" data-disc="loc" data-q="${id}" data-f="${esc(`title/${q.id}`)}" title="${esc(T('Show this in the diagram', '在圖上看這個地方'))}">${esc(q.question)}</button>
    ${optionsHTML(x)}
    <div class="dq-f"><button class="btn sm" data-disc="ask" data-q="${id}" data-f="${esc(`ask/${q.id}`)}" aria-expanded="${talking}">${
      talking ? T('Close the talk', '收起討論') : d.said.some(y => y.question === q.id) ? T('See the talk about this', '看這題的討論') : T('Not sure? Talk this one over', '還不確定？先討論這一題')
    }</button><span class="sp"></span><button class="lnk" data-disc="skip" data-q="${id}" data-f="${esc(`skip/${q.id}`)}"${off}>${x.planned ? T('Leave it open', '先不定') : T('Skip for now', '先跳過')}</button></div>${talking && !roomBeside() ? `<div class="dtalk in-card">${threadHTML(d, x)}</div>` : ''}</div>`;
}

/** Whether the talk has room beside the panel; else it is under the options. */
const roomBeside = () => !phone() && window.innerWidth - $('.side').offsetWidth - $('.rail').offsetWidth >= 840;

/** The talk about one question: what was said, some ways to start, and the field. */
function threadHTML(d: Discussion, x: Decision): string {
  const q = x.question;
  const id = esc(q.id);
  const off = usable() ? '' : ' disabled';
  const talk = talkHTML(d, q.id);
  const starts = [
    T('Which would you pick, and why?', '你會選哪個，為什麼？'),
    T('What is the difference in practice?', '實際用起來差在哪？'),
    T('What happens if we decide this later?', '晚點再決定會怎樣？'),
  ];
  return `<div class="dthread">${
    talk || `<p class="dsay">${esc(Tf('Only about “{t}”. Ask about the trade-offs or tell me your situation; then pick.', '只談「{t}」。可以問代價，或說你的狀況，夠清楚了再選。', { t: q.title }))}</p>`
  }${usable() && !talk ? `<div class="sugs">${starts.map((t, i) => `<button class="sug" data-disc="quick" data-q="${id}" data-f="quick/${i}">${esc(t)}</button>`).join('')}</div>` : ''}</div><div class="dask"><input data-ask-about="${id}" data-f="${esc(`asked/${q.id}`)}" value="${esc(mine.get(q.id)?.ask ?? '')}" placeholder="${esc(T('Ask, or tell me your situation…', '問代價、說你的狀況…'))}" aria-label="${esc(T('Talk about this question', '討論這一題'))}"><button class="btn sm" data-disc="asksend" data-q="${id}" data-f="asksend"${off}>${T('Send', '送出')}</button></div>`;
}

let talkDrawn = '';

/** Draws the talk beside the panel, when it is open and has the room. */
export function renderTalk(): void {
  const box = $('#discTalk');
  const d = disc();
  const x = atHand();
  const on = talking && UI.side === 'discuss' && !UI.max && S.disc?.state === 'ready' && !restart && !(d?.drafts && !back) && !!d && !!x && roomBeside();
  if (composing && on) return;
  const html = on ? `<div class="dt-h"><b>${T('Talk this one over', '討論這一題')}</b><span class="sp"></span><button class="lnk" data-disc="ask" data-q="${esc(x!.question.id)}" data-f="talkoff">${T('Close', '收起')}</button></div>${threadHTML(d!, x!)}` : '';
  $('#app').classList.toggle('talking', on);
  if (html === talkDrawn) return;
  talkDrawn = html;
  redraw(box, () => {
    box.hidden = !on;
    box.innerHTML = html;
  });
  const t = $('.dthread', box);
  // The newest answer from its start, not its end.
  const last = $$('.dans', box).at(-1);
  if (t && last) t.scrollTop += last.getBoundingClientRect().top - t.getBoundingClientRect().top;
}

/** A settled question in a list; it can be taken up again. */
function rowHTML(x: Decision, text: string, again: string): string {
  const id = esc(x.question.id);
  const title = x.question.targets.some(known)
    ? `<button data-disc="loc" data-q="${id}" data-f="${esc(`row/${x.question.id}`)}" title="${esc(T('Show this in the diagram', '在圖上看這個地方'))}">${esc(x.question.title)}</button>`
    : `<span class="muted">${esc(x.question.title)} · ${T('no longer in the design', '設計裡已經沒有了')}</span>`;
  return `<div class="ddec"><div class="w" data-q="${id}">${title}<b>${esc(text)}</b></div>${x.commentId ? `<span class="pill">${T('Now a comment', '已變成評論')}</span>` : x.settled ? `<span class="pill">${T('No change needed', '不用改')}</span>` : ''}<button class="lnk" data-disc="reopen" data-q="${id}" data-f="${esc(`reopen/${x.question.id}`)}"${usable() ? '' : ' disabled'}>${again}</button></div>`;
}

/** What the agent would settle itself: one line each, with what it goes by now; an item opens as a question. */
function planHTML(d: Discussion, list: Decision[]): string {
  return `<div class="dplan${fresh(`${d.id}/plan/${list[0]!.question.id}`)}"><b class="dplan-h">${T('The rest, I would settle like this', '其他的，我打算這樣定')}</b><p class="dsay">${T('Nothing here needs an answer. Look it over, change what you disagree with, and accept the rest.', '不用一題一題答。看過一遍，不同意的改掉，其他照收。')}</p>${list
    .map(x => {
      const q = x.question;
      const id = esc(q.id);
      const a = answerOf(x);
      const on = item === q.id;
      const skip = !!a && 'skip' in a;
      const o = a && 'pick' in a ? q.options.find(y => y.key === a.pick)! : q.options[0]!;
      const own = a && 'own' in a ? a.own : '';
      const mark = skip ? T('Left open', '先不定') : a && (own || o !== q.options[0]) ? T('Your choice', '你改的') : '';
      return `<div class="dpi${skip ? ' skip' : ''}${on ? ' on' : ''}"><div class="dpi-h"><div class="w"><button data-disc="loc" data-q="${id}" data-f="${esc(`row/${q.id}`)}" title="${esc(T('Show this in the diagram', '在圖上看這個地方'))}">${esc(q.title)}</button>${mark ? `<span class="pill">${mark}</span>` : ''}<b>${esc(own || o.label)}</b>${!own && o.cost && !skip ? `<small>− ${esc(o.cost)}</small>` : ''}</div><button class="lnk" data-disc="item" data-q="${id}" data-f="${esc(`item/${q.id}`)}" aria-expanded="${on}" aria-label="${esc(`${on ? T('Close', '收起') : T('Change or talk', '改或討論')}${T(': ', '：')}${q.title}`)}">${on ? T('Close', '收起') : T('Change or talk', '改或討論')}</button></div>${on ? questionHTML(d, x) : ''}</div>`;
    })
    .join('')}</div>`;
}

function draftsHTML(d: Discussion): string {
  const left = d.drafts!.filter(x => !removed.has(x.id));
  const title = (id: string) => d.decisions.find(x => x.question.id === id)?.question.title ?? id;
  const skipped = d.decisions.filter(x => x.status === 'skipped');
  return `<p class="dsay">${
    d.drafts!.length
      ? T('These are comment drafts. Edit or delete them here. Nothing changes until you add them.', '這是我整理的評論草稿，可以直接改字或刪掉。按下「加入」之前，設計和評論都不會變。')
      : T('These decisions all match the design as it is. Nothing to change.', '這些決定都和現在的設計一樣，沒有要改的地方。')
  }</p>${lineHTML(d)}${left
    .map(x => {
      const id = esc(x.id);
      return `<div class="ddraft${fresh(`${d.id}/draft/${x.id}/${x.text}`)}" data-draft-id="${id}">${locHTML(x.targets, `data-draft-id="${id}"`, `loc/draft/${x.id}`)}<textarea data-draft="${id}" data-f="${esc(`draft/${x.id}`)}" rows="2" aria-label="${esc(T('Comment draft', '評論草稿'))}">${esc(edits.get(x.id) ?? x.text)}</textarea><div class="dfrom"><span>${esc(Tf('From: {t}', '來自：{t}', { t: x.decisions.map(title).join(T(', ', '、')) }))}</span><button class="lnk" data-disc="rmdraft" data-draft-id="${id}" data-f="${esc(`rm/${x.id}`)}">${T('Delete', '刪掉')}</button></div></div>`;
    })
    .join('')}${
    d.noChange.length
      ? `<div class="sec-h dsec">${T('No change needed', '不用改')} · ${d.noChange.length}</div>${d.noChange
          .map(n => {
            const x = d.decisions.find(y => y.question.id === n.decision);
            return `<div class="dnone">${esc(x ? Tf('{a}: {b}', '{a}：{b}', { a: x.question.title, b: answered(x) }) : n.decision)}<small>${esc(n.reason)}</small></div>`;
          })
          .join('')}`
      : ''
  }${skipped.length ? `<div class="sec-h dsec">${T('Skipped, still open', '跳過、還沒決定')} · ${skipped.length}</div>${skipped.map(x => `<div class="dnone">${esc(x.question.question)}</div>`).join('')}` : ''}`;
}

/** The agent's own line: what it said in the last turn. With nothing left to ask, its latest, which closed the discussion. */
function lineHTML(d: Discussion, closing = false): string {
  const i = d.said.findLastIndex(x => x.role === 'agent' && x.question === undefined);
  if (i < 0 || (!closing && (saidFrom === null || i < saidFrom))) return '';
  return `<div class="dsay${fresh(`${d.id}/said/${i}`)}">${said(d.said[i]!.text)}</div>`;
}

export function discussHTML(): string {
  return prdIntroHTML() + discussBodyHTML();
}

function discussBodyHTML(): string {
  const s = S.disc;
  if (!s || !S.data) return `<div class="empty-note">${T('Loading…', '讀取中…')}</div>`;
  if (s.state !== 'ready') return setupHTML(s);
  const d = s.discussion;
  if (!d || restart) return startHTML();
  const open = asking(d);
  const rest = planned(d);
  const done = decided(d);
  const skipped = d.decisions.filter(x => x.status === 'skipped');
  const count = (label: string, n: number) => `<span>${label} <b>${n}</b></span>`;
  let h = `<div class="dstat">${count(T('Decided', '已決定'), done.length)}${count(T('Open', '待決定'), openOf(d).length)}${count(T('Skipped', '跳過'), skipped.length)}<span class="sp"></span>${btn('restart', T('Start over', '重新開始'), 'lnk2')}</div>`;
  if (d.drafts && !back) return h + draftsHTML(d);
  if (d.scope) h += `<div class="ctxchips dscope"><span class="cchip"><span>📍 ${esc(Tf('Only {w}', '只談 {w}', { w: fullLabel(d.scope) }))}</span></span></div>`;
  if (note) h += `<p class="dsay dnote">${esc(note)}</p>`;
  if (openOf(d).length && usable() && Math.max(...openOf(d).map(x => x.version)) < S.data.version)
    h += `<p class="dsay">${T(`The design is now v${S.data.version}. I will read it again before the next round.`, `設計已經變成 v${S.data.version}，下一輪我會重新讀過再問。`)}</p>`;
  // What became of a question asked back is on its card.
  const last = d.said.at(-1);
  const onCard = talking && last?.role === 'captain' && last.question !== undefined && atHand()?.question.id === last.question;
  h += lineHTML(d, !openOf(d).length && !s.busy) + (onCard ? '' : errorHTML());
  if (s.busy && !usable() && !onCard) h += working(s.live);
  h += permsHTML('discuss');
  const more = unasked(d).length;
  if (more && usable() && !open.length)
    h += `<div class="sugs"><button class="sug" data-disc="points" data-f="points"><b>${esc(T(`Answer the ${more} open question${more === 1 ? '' : 's'}`, `回答 ${more} 個待決定的問題`))}</b><small>${T('Left open in the design, with options to pick from', '設計裡還沒決定的事，用選的回答')}</small></button></div>`;
  const list = done.length
    ? `<details class="ddl"${(listOpen ?? !openOf(d).length) ? ' open' : ''}><summary data-disc="list" data-f="list">${T('Decided', '已決定的事')} · ${done.length}</summary>${done.map(x => rowHTML(x, answered(x), T('Reopen', '翻案'))).join('')}</details>`
    : '';
  if (rest.length && !(s.busy && !usable() && !onCard)) h += planHTML(d, rest);
  const x = open.length ? atHand() : undefined;
  // What is left for sure: the rest of this round, and the open points not asked yet.
  const after = open.length - 1 + (d.scope === null ? more : 0);
  const at = (y: Decision) => done.length + skipped.length + open.indexOf(y) + 1;
  if (x) h += (open.length ? `<div class="dnav">${stepsHTML(open, x, `<span class="ds-n">${esc(T(`Question ${at(x)}${after ? ` · ${after} more` : ''}`, `第 ${at(x)} 題${after ? ` · 後面還有 ${after} 題` : ''}`))}</span><span class="sp"></span>`)}</div>` : '') + questionHTML(d, x);
  h += list;
  if (skipped.length) h += `<div class="sec-h">${T('Skipped, still open', '跳過、還沒決定')}</div>${skipped.map(x => rowHTML(x, x.question.question, T('Discuss now', '現在談'))).join('')}`;
  return h;
}

/** The next question without an answer, when the one at hand has its own. */
function nextUp(open: Decision[]): Decision | undefined {
  const x = atHand();
  if (!x || !answerOf(x)) return;
  const at = open.indexOf(x);
  return [...open.slice(at + 1), ...open.slice(0, at)].find(y => !answerOf(y));
}

/** The way on from the question at hand; the answers go to the agent with the last one. */
const goHTML = () => {
  const x = atHand();
  return btn('go', T('Decide, next question', '決定，下一題'), 'btn primary', x && answerOf(x) ? '' : 'disabled');
};

/** To the next question without an answer, or with all answers to the agent. */
function goOn(byKey: boolean): void {
  const to = nextUp(asking(disc()));
  if (!to) {
    follow = byKey;
    return void send();
  }
  turnTo(to.question.id);
  renderSide();
  if (byKey) $(`${UI.max ? '.dstrip' : '.side'} .dq-t[data-q="${CSS.escape(to.question.id)}"]`)?.focus({ preventScroll: true });
  if (!UI.max) $('#sideBody').scrollTop = 0;
}

export function discussFootHTML(): string {
  const s = S.disc;
  const d = s?.discussion;
  const quiet = `<span class="dquiet">${T('Discussing only reads the design', '討論只會讀設計，不會改它')}</span>`;
  if (!s || s.state !== 'ready' || !d || restart) return quiet;
  if (d.drafts && !back) {
    const n = kept(d).length;
    return `${btn('back', T('Back', '回到討論'))}<span class="sp"></span>${btn('confirm', !n && d.noChange.length ? T('Done', '完成') : T(`Add comments (${n})`, `加入 ${n} 則評論`), 'btn primary', (n || d.noChange.length) && !sending ? '' : 'disabled')}`;
  }
  if (!usable()) return `${quiet}<span class="sp"></span>${s.busy ? btn('stop', T('Stop', '停止')) : ''}`;
  const open = asking(d);
  const w = waiting(d) + unsent(d);
  const list = planned(d);
  if (list.length) {
    const n = list.filter(x => { const a = answerOf(x); return !a || !('skip' in a); }).length;
    return `${w ? btn('draft', T(`Only what I decided (${w})`, `只整理我決定的 (${w})`)) : ''}<span class="sp"></span>${btn('accept', n ? T(`Settle these, make comments (${n + waiting(d)})`, `照這樣定，整理成評論 (${n + waiting(d)})`) : T('Leave all of these open', '這些都先不定'), 'btn primary')}`;
  }
  // With nothing left to ask, the discussion is over; the agent looks for more only when told to.
  const go = open.length ? goHTML() : s.error || unasked(d).length ? '' : btn('deeper', T('Look for more', '再深入找問題'));
  return `${go}<span class="sp"></span>${btn('draft', `${T('Turn into comments', '整理成評論')}${w ? ` (${w})` : ''}`, `btn${open.length ? '' : ' primary'}`, w ? '' : 'disabled')}`;
}

/** Draws `root` again. What is being typed there keeps its text and its caret; returns the field, and where it was. */
function redraw(root: HTMLElement, draw: () => void): { field: HTMLElement; y: number } | null {
  const was = document.activeElement as HTMLInputElement | null;
  const key = was && root.contains(was) ? was.dataset.f : undefined;
  const caret = key && was!.matches('input,textarea') ? ([was!.selectionStart, was!.selectionEnd] as const) : null;
  const y = key ? was!.getBoundingClientRect().top : 0;
  draw();
  const now = key ? $<HTMLInputElement>(`[data-f="${CSS.escape(key)}"]`, root) : null;
  if (now && now !== document.activeElement) {
    drawing = true;
    now.focus({ preventScroll: true });
    drawing = false;
    if (caret) now.setSelectionRange(...caret);
  }
  return now && caret ? { field: now, y } : null;
}

let drawn = '';

/** Draws the tab; the field being typed in also keeps its place on the screen. */
export function renderDiscuss(entered: boolean): void {
  const body = $('#sideBody');
  // Replacing the field would cut off a Chinese or Japanese word being composed; it is drawn when that ends.
  if (composing && !entered) return;
  const html = discussHTML();
  const foot = discussFootHTML();
  if (!entered && html === drawn && foot === $('#discFoot').dataset.html) return;
  const top = entered ? 0 : body.scrollTop;
  const typed = redraw($('.side'), () => {
    if (entered || html !== drawn) body.innerHTML = html;
    $('#discFoot').innerHTML = $('#discFoot').dataset.html = foot;
    drawn = html;
    body.scrollTop = top;
  });
  if (!typed) return;
  const moved = typed.field.getBoundingClientRect().top - typed.y;
  if (phone()) window.scrollBy(0, moved);
  else body.scrollTop += moved;
}

/* ---------- the strip under the maximised middle ---------- */

/** What can be done with the round from here: send it, or wait for the agent. */
function stripGoHTML(): string {
  const s = S.disc!;
  const open = asking(disc());
  if (!usable()) return `<span class="msg-a"><span class="working">${T('The agent is thinking', 'agent 在想')}</span></span>${s.busy ? btn('stop', T('Stop', '停止'), 'btn sm') : ''}`;
  return open.length ? goHTML() : '';
}

const arrow = (a: string, label: string, mark: string, off: boolean) => btn(a, mark, 'btn sm icon', `aria-label="${esc(label)}" title="${esc(label)}"${off ? ' disabled' : ''}`);

/** The arrows to the questions beside `x`, after `head`. */
function stepsHTML(open: Decision[], x: Decision, head = ''): string {
  const at = open.indexOf(x);
  return `${head}${arrow('prev', T('Previous question', '上一題'), '‹', at === 0)}${arrow('next', T('Question after this', '後一題'), '›', at === open.length - 1)}`;
}

function stripHTML(): string {
  const open = asking(disc());
  const x = stripQ();
  const at = x ? open.indexOf(x) : -1;
  const fold = folded ? T('Expand', '展開') : T('Collapse', '收合');
  const head = x
    ? `<span class="ds-n">${at + 1}/${open.length}</span><span class="ds-k">${esc(x.question.title)}</span>${
        folded ? `<button class="dq-t" data-disc="loc" data-q="${esc(x.question.id)}" data-f="${esc(`title/${x.question.id}`)}">${esc(x.question.question)}</button>` : '<span class="sp"></span>'
      }${stepsHTML(open, x)}`
    : `<span class="ds-k">${T('Discuss', '討論')}</span><span class="sp"></span>`;
  return `<div class="ds-h">${head}<span class="ds-go">${stripGoHTML()}</span>${x ? arrow('fold', fold, folded ? '▴' : '▾', false) : ''}</div>${errorHTML()}${
    x && !folded
      ? `<div class="ds-q" data-q="${esc(x.question.id)}"><button class="dq-t" data-disc="loc" data-q="${esc(x.question.id)}" data-f="${esc(`title/${x.question.id}`)}" title="${esc(x.question.why)}">${esc(x.question.question)}</button>${optionsHTML(x)}</div>`
      : ''
  }`;
}

/** What the strip shows; null when a field in it has changed since. */
let stripDrawn: string | null = '';

export function renderStrip(): void {
  const box = $('#discStrip');
  const on = stripOn();
  if (composing && on) return;
  const html = on ? stripHTML() : '';
  if (html === stripDrawn) return;
  stripDrawn = html;
  const before = box.offsetHeight;
  redraw(box, () => {
    box.hidden = !on;
    box.innerHTML = html;
  });
  if (on && box.offsetHeight > before) showLit();
}

/** Keeps what the question is about in the part of the middle that is left above the strip. */
export function showLit(): void {
  if (stripOn()) $('.pane.show .el.lit')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** A field changed: its card and the buttons follow, and the field itself is left alone. */
function typed(e: Event): void {
  const t = e.target as HTMLInputElement;
  const id = t.dataset.own;
  if (id !== undefined) {
    const own = !!t.value.trim();
    Object.assign(my(id), { own: t.value, byHand: own, skip: false });
    const box = t.closest('.dq,.ds-q')!;
    if (own) $$('.dopt[role]', box).forEach(x => x.setAttribute('aria-checked', 'false'));
    const on = !!answerOf(disc()!.decisions.find(x => x.question.id === id)!);
    t.closest('.dopt')!.classList.toggle('on', own);
    box.classList.toggle('done', on);
    box.classList.remove('skip');
  } else if (t.dataset.askAbout !== undefined) my(t.dataset.askAbout).ask = t.value;
  else if (t.dataset.draft !== undefined) edits.set(t.dataset.draft, t.value);
  else return;
  if (UI.max) {
    $('.ds-go', $('#discStrip')).innerHTML = stripGoHTML();
    stripDrawn = null;
    return;
  }
  const foot = $('#discFoot');
  foot.innerHTML = foot.dataset.html = discussFootHTML();
}

/** What an element of the tab is about: an option, else its question, decision or draft. */
function about(el: Element | null): string[] | null {
  const box = el?.closest<HTMLElement>('[data-q],[data-draft-id]');
  const d = disc();
  if (!box || !d) return null;
  if (box.dataset.draftId) return d.drafts?.find(x => x.id === box.dataset.draftId)?.targets ?? null;
  const q = d.decisions.find(x => x.question.id === box.dataset.q)?.question;
  const o = q?.options.find(x => x.key === el!.closest<HTMLElement>('[data-o]')?.dataset.o);
  return o?.targets.length ? o.targets : (q?.targets ?? null);
}

export function initDiscuss(): void {
  for (const root of [$('.side'), $('#discTalk'), $('#discStrip')]) listen(root);
  window.addEventListener('resize', () => talking && showing() && renderSide());
  window.addEventListener('pagehide', keep);
}

function listen(root: HTMLElement): void {
  root.addEventListener('click', e => {
    const t = e.target as Element;
    const own = t.closest('.dopt.own')?.querySelector<HTMLInputElement>('[data-own]');
    // A typed answer is chosen again by clicking it.
    if (own?.value.trim() && !my(own.dataset.own!).byHand) return typed({ target: own } as unknown as Event);
    const b = t.closest<HTMLButtonElement>('[data-disc]');
    if (b && !b.disabled) click(b, e.detail === 0);
  });
  root.addEventListener('input', typed);
  root.addEventListener('compositionstart', () => (composing = true));
  root.addEventListener('compositionend', () => {
    composing = false;
    setTimeout(() => showing() && !composing && renderSide());
  });
  root.addEventListener('keydown', e => {
    const id = (e.target as HTMLElement).dataset.askAbout;
    if (id === undefined || !isEnter(e)) return;
    e.preventDefault();
    void ask(id);
  });
  const point = (targets: string[] | null) => {
    if (!showing() || JSON.stringify(targets) === JSON.stringify(hover)) return;
    hover = targets;
    lightDiscuss();
  };
  root.addEventListener('mouseover', e => point(about(e.target as Element)));
  root.addEventListener('focusin', e => {
    const { own, askAbout } = (e.target as HTMLElement).dataset;
    const id = own ?? askAbout;
    if (id !== undefined && !drawing) turnTo(id);
    point(about(e.target as Element));
  });
  root.addEventListener('mouseleave', () => point(null));
  root.addEventListener('focusout', () => point(null));
}
