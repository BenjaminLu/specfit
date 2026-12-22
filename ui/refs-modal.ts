// The References modal: the pages a design comes from (PRDs marked), Figma files and repos.
// It reads and writes POST/PATCH/DELETE api/refs; the server mirrors the list into design.md's
// References section. It sits in #modalRoot with the id `scrim`, so Escape and a click outside
// close it as they close Export.

import { closePopover } from './comment-mode.ts';
import { T, Tf } from './i18n.ts';
import { ago, api, groupedRefs, onConfluence, holdingStream, isPull, issueChanged, issueState, S, updated, whyRefused, type DocView } from './state.ts';
import { $, esc, toast } from './util.ts';

type Page = DocView['refs']['pages'][number];

/** A page's role, as one click goes round them: a plain page, a PRD, a Specfit design, a plain page again. */
const NEXT_ROLE = { page: 'prd', prd: 'design', design: null } as const;

const tag = (p: Page) => {
  if (p.kind === 'figma') return '<span class="rf-tag fig">Figma</span>';
  if (p.kind === 'issue') return `<span class="rf-tag gh">${isPull(p.url) ? 'PR' : 'Issue'}</span>`;
  if (p.kind === 'link') return `<span class="rf-tag">${esc(T('Link', '連結'))}</span>`;
  const role = p.role ?? 'page';
  const next = NEXT_ROLE[role];
  const tip =
    role === 'design'
      ? `${designTip(p)}. ${T('Click to make it a plain page', '點一下改成一般頁面')}`
      : role === 'prd'
        ? T('A PRD: click to mark it as a Specfit design', 'PRD：點一下標成 Specfit design')
        : T('A page: click to mark it as a PRD', '一般頁面：點一下標成 PRD');
  const label = role === 'design' ? 'Design' : role === 'prd' ? 'PRD' : T('page', '頁面');
  return `<button class="rf-tag${role === 'page' ? '' : ` ${role}`}" data-role="${esc(p.url)}" data-next="${next ?? ''}" title="${esc(tip)}">${label}</button>`;
};

const designTip = (p: Page) =>
  Tf(
    'Specfit design{n}{v}. Its API is taken as given; where this design needs something it does not offer, the agent adds a point to confirm instead of changing it',
    'Specfit design{n}{v}。它的 API 當成既定介面；需要它沒有的東西時，agent 會加待確認，不會改它',
    { n: p.seen?.name ? ` · ${p.seen.name}` : '', v: p.seen?.design !== undefined ? ` · version ${p.seen.design}` : '' },
  );

const meta = (text: string, tip = '') => `<span class="muted small rf-meta"${tip ? ` title="${esc(tip)}"` : ''}>${esc(text)}</span>`;

/** Where a page stands: its version, followed or not; an update has its own tag and button instead. */
function stateHTML(p: Page, d: DocView): string {
  if (p.kind === 'figma') return meta(T('link only', '只存連結'));
  if (p.kind === 'link') return meta(T('link only', '只存連結'), T('The agent sees only the address, not what it says', 'agent 只看得到網址，不讀內容'));
  if (p.kind === 'issue') return issueStateHTML(p, d);
  const v = p.seen ? `v${p.seen.version} · ` : '';
  if (!p.follow) return meta(v + T('not followed', '不再追蹤'), p.seen ? Tf('Stays at v{v}; a change on Confluence is not mentioned', '停在 v{v}；Confluence 上改了也不會提醒', { v: p.seen.version }) : '');
  if (updated(p)) {
    const [a, b] = [p.seen!.version, p.latest!];
    const wait = reviewWait(d);
    return `<span class="rf-tag upd" title="${esc(Tf('You last took in v{a}; Confluence now has v{b}', '你上次採用的是 v{a}，Confluence 上現在是 v{b}', { a, b }))}">v${a} → v${b}</span><button class="btn sm primary" data-review="${esc(p.url)}" title="${esc(
      wait ?? T('Compares the two versions and turns what affects this design into points to confirm; the spec itself is not changed', '比對兩版，把影響這份 design 的地方變成待確認；spec 本身不改'),
    )}"${wait ? ' disabled' : ''}>${esc(T('Review changes', '檢視改動'))}</button>`;
  }
  const same = d.refs.results.some(r => r.url === p.url && r.state === 'same');
  return same ? meta(v + T('up to date', '已是最新'), T('Followed: you are told when there is a new version', '追蹤中：有新版本時會提醒你')) : meta(v + T('followed', '追蹤中'), T('You are told when there is a new version', '有新版本時會提醒你'));
}

/** Where an issue stands: its state and comments, a changed snapshot, or how old the snapshot a failure falls back on is. */
function issueStateHTML(p: Page, d: DocView): string {
  const i = p.issue;
  const tip = T('Read with gh into a snapshot; checked when the design opens and every 30 minutes while it is open, and written again only when its content changed', '用 gh 讀進來存成快照；開 design 時和開著時每 30 分鐘檢查一次，內容沒變就不動');
  if (!i) return meta(d.refs.checking ? T('reading…', '讀取中…') : T('not read yet', '還沒讀'));
  const st = issueState(i.state);
  if (!p.follow) return meta(`${st} · ${T('not followed', '不再追蹤')}`, Tf('Stays at the snapshot last changed {t}', '停在 {t}更新的快照', { t: ago(i.at) }));
  if (d.refs.results.some(r => r.url === p.url && r.state === 'failed')) return meta(`${st} · ${ago(i.at)}`, T('When the snapshot in use last changed', '現在用的快照是什麼時候更新的'));
  const comments = Tf('{n} comments', '{n} 則留言', { n: i.comments });
  if (issueChanged(p)) return `<span class="rf-tag upd" title="${esc(T('The content changed since the last read; the agent reads the new snapshot from the next round', '上次讀取後內容變了；下一輪 agent 會讀到新的快照'))}">${esc(T('Content updated', '內容有更新'))}</span>${meta(`${st} · ${comments}`, tip)}`;
  return meta(`${st} · ${comments}`, tip);
}

/** Why Review changes waits: a round or the design being written holds design.md. Null: it can go. */
export function reviewWait(d: DocView): string | null {
  if (d.prd?.stage === 'generating') return T('The agent is writing the design; review the change when it is done', 'agent 正在產生 design，等它結束再檢視改動');
  if (S.round || S.chat || S.imp || d.review || d.apply || d.chat || d.import) return T('The agent is working; review the change when it is done', 'agent 正在處理，等它結束再檢視改動');
  return null;
}

/** Why the last check could not read the page; a page no longer followed has nothing to say. */
function errHTML(p: Page, d: DocView): string {
  if (!p.follow) return '';
  const f = d.refs.results.find(r => r.url === p.url && r.state === 'failed');
  if (!f) return '';
  const kept = p.kind === 'issue' && p.issue ? Tf('. The snapshot last changed {t} is used', '。先用 {t}更新的快照', { t: ago(p.issue.at) }) : '';
  return `<span class="rf-err" title="${esc(f.error ?? '')}">${esc(Tf('Could not read it: {e}', '讀不到：{e}', { e: f.error ?? '' }) + kept)}</span>`;
}

/** A page's ⋯ menu: stop or start following, remove; a Figma file has only its ✕. */
function moreHTML(p: Page): string {
  if (p.kind === 'issue') return issueMoreHTML(p);
  if (p.kind === 'figma' || p.kind === 'link' || !onConfluence(p)) return `<button class="rf-x" data-del="${esc(p.url)}" aria-label="${esc(T('Remove', '移除'))}">✕</button>`;
  const v = p.seen ? `v${p.seen.version}` : '';
  const follow = p.follow
    ? [T('Stop following', '不再追蹤'), v ? Tf('Stays at {v}; a newer version is not mentioned', '停在 {v}，之後有新版本也不提醒', { v }) : T('A newer version is not mentioned', '之後有新版本也不提醒')]
    : [T('Follow again', '恢復追蹤'), T('From the version on Confluence now', '從現在 Confluence 上的版本開始')];
  const more = T('More', '更多');
  return `<span class="rf-more"><button class="rf-x" data-more aria-label="${esc(more)}" title="${esc(more)}">⋯</button><div class="popmenu" role="menu" hidden><button class="vitem" role="menuitem" data-follow="${esc(p.url)}" data-on="${p.follow ? '0' : '1'}"><span><div class="vt">${esc(follow[0]!)}</div><div class="vw">${esc(follow[1]!)}</div></span></button><button class="vitem" role="menuitem" data-del="${esc(p.url)}"><span><div class="vt rf-del">${esc(T('Remove this reference', '移除這個參考'))}</div></span></button></div></span>`;
}

const item = (attrs: string, t: string, w = '', cls = '') => `<button class="vitem" role="menuitem" ${attrs}><span><div class="vt${cls}">${esc(t)}</div>${w ? `<div class="vw">${esc(w)}</div>` : ''}</span></button>`;

/** An issue's ⋯ menu: read it again now, stop or start following, open it on GitHub, remove it. */
function issueMoreHTML(p: Page): string {
  const more = T('More', '更多');
  const items =
    (p.follow ? item(`data-reread="${esc(p.url)}"`, T('Read again', '重新讀取'), T('Read it with gh now; nothing changes when its content is the same', '現在用 gh 再讀一次；內容沒變就不動')) : '') +
    (p.follow
      ? item(`data-follow="${esc(p.url)}" data-on="0"`, T('Stop following', '不再追蹤'), T('Keeps the snapshot as it is; it is not checked again', '保留現在的快照，之後不再檢查'))
      : item(`data-follow="${esc(p.url)}" data-on="1"`, T('Follow again', '恢復追蹤'), T('Read it again now, and on every check', '現在再讀一次，之後照常檢查'))) +
    item(`data-open="${esc(p.url)}"`, T('Open on GitHub', '在 GitHub 打開')) +
    item(`data-del="${esc(p.url)}"`, T('Remove this reference', '移除這個參考'), '', ' rf-del');
  return `<span class="rf-more"><button class="rf-x" data-more aria-label="${esc(more)}" title="${esc(more)}">⋯</button><div class="popmenu" role="menu" hidden>${items}</div></span>`;
}

/** Reads one followed page or issue again now. */
export async function reread(url: string): Promise<void> {
  try {
    // What the check finds comes with refs:changed; this answer is older than those events can be, so it is not kept.
    await api('POST', 'api/refs/check', { url });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

const groupHead = (g: { key: string; name: string; host: string; reads: 'round' | 'write' | 'no' }) => {
  const reads =
    g.reads === 'round'
      ? T('the agent reads them every round', 'agent 每一輪都讀內容')
      : g.reads === 'write'
        ? T('PRD and Design pages are read when the design is written', 'PRD、Design 頁面在產生 design 時讀')
        : g.key.startsWith('page:')
          ? T('the agent gets the addresses only', 'agent 只拿到網址')
          : T('links only', '只存連結');
  return `<div class="rf-group"><b>${esc(g.name)}</b><span class="rf-host">${esc(g.host)}</span><span class="rf-reads">${esc(reads)}</span></div>`;
};

const pagesHTML = (d: DocView) =>
  groupedRefs(d.refs.pages)
    .map(g => groupHead(g) + rowsHTML(g.refs, d))
    .join('');

const rowsHTML = (ps: Page[], d: DocView) =>
  ps
    .map(p => {
      const cls = updated(p) || issueChanged(p) ? ' upd' : (p.kind === 'page' || p.kind === 'issue') && !p.follow ? ' off' : '';
      const err = errHTML(p, d);
      return `<div class="rf-ref${cls}${err ? ' err' : ''}">${tag(p)}<span class="rf-u" title="${esc(p.url)}">${esc(p.url)}</span>${d.prd?.added.includes(p.url) ? `<span class="rf-tag new">${esc(T('new', '新加'))}</span>` : ''}${stateHTML(p, d)}${moreHTML(p)}${err}</div>`;
    })
    .join('');

/** Check for updates, at the right of PAGES; while a check runs, how far it is. */
function checkHTML(d: DocView): string {
  const followed = d.refs.pages.filter(p => (p.kind === 'page' || p.kind === 'issue') && p.follow).length;
  if (!followed) return '';
  const text = d.refs.checking ? Tf('Checking… ({n} / {all})', '檢查中…（{n} / {all}）', { n: d.refs.done, all: d.refs.total }) : T('Check for updates', '檢查更新');
  return `<button class="lnk" id="rfCheck"${d.refs.checking ? ' disabled' : ''}>${esc(text)}</button>`;
}

const reposHTML = (d: DocView) =>
  d.refs.repos
    .map(r => `<div class="rf-ref"><span class="rf-tag">repo</span><span class="rf-u">${esc(r.folder)} @ ${esc(r.branch)}</span><button class="rf-x" data-repo="${esc(r.folder)}" data-branch="${esc(r.branch)}" aria-label="${esc(T('Remove', '移除'))}">✕</button></div>`)
    .join('') || `<div class="rf-none">${esc(T('No repo. Link one when you import, or with: specfit link <path>', '沒有倉庫。匯入時可以加，或用 specfit link <路徑>'))}</div>`;

function body(d: DocView): string {
  return `<h3>${T('References', 'References / 參考資料')}</h3>
<div class="rf-sub">${esc(T("These are listed in design.md's References section, and are what the agent reads when it writes the design.", '這些會列在 design.md 的 References 段落，也是 agent 生成時讀的來源。'))}</div>
<h4>${esc(T('References', '參考'))}<span id="rfCheckAt">${checkHTML(d)}</span></h4><div id="rfPages">${pagesHTML(d)}</div>
<form class="rf-add" id="rfAdd"><input type="url" id="rfUrl" required placeholder="${esc(T('Paste a Confluence, Figma or GitHub issue / PR address, or any other', '貼上 Confluence、Figma、GitHub issue / PR，或任何網址'))}"><button class="btn sm" type="submit">Add</button></form>
<label class="rf-prd"><input type="checkbox" id="rfPrd"${d.refs.pages.some(p => p.role === 'prd') ? ' checked' : ''}> ${esc(T('This is a PRD', '這是 PRD'))}</label>
<h4>Repos</h4><div id="rfRepos">${reposHTML(d)}</div>
<div id="rfWarn">${warnHTML(d)}</div>
<div class="rf-foot"><span class="rf-note">${esc(T('GitHub issues and PRs are read with the gh on your computer, as context for the agent; Figma and other addresses are kept as links.', 'GitHub issue 和 PR 用你電腦上的 gh 讀內容，當成 agent 的參考；Figma 和其他網址只存連結。'))}</span><button class="btn" id="rfDone">Done</button></div>`;
}

/** Not now: the box stays away until the modal opens again. */
let notNow = false;

/** The PRD references differ from those the design was written from: offer to write it again. */
function warnHTML(d: DocView): string {
  if (notNow || !d.prd || d.prd.stage !== 'designed' || !d.prd.changed) return '';
  return `<div class="rf-warn"><b>${esc(T('The PRD changed.', 'PRD 變了。'))}</b>${esc(
    T(
      'Write the design again from the new PRD? Your part and what Discuss decided are kept, and it becomes one new version (the old one stays in the history).',
      '要依新的 PRD 重新產生 design 嗎？會保留你的範圍和討論中已決定的事，產生成新的一版（舊版可以在歷史裡找回）。',
    ),
  )}<div class="rf-acts"><button class="btn sm" id="rfNotNow">${esc(T('Not now', '先不要'))}</button><button class="btn sm primary" id="rfRegen">${esc(T('Regenerate', 'Regenerate / 重新產生'))}</button></div></div>`;
}

/** Only the lists: what the captain is typing stays. */
function lists(d: DocView): void {
  if (!$('#rfModal')) return;
  $('#rfPages').innerHTML = pagesHTML(d);
  $('#rfCheckAt').innerHTML = checkHTML(d);
  $('#rfRepos').innerHTML = reposHTML(d);
  $('#rfWarn').innerHTML = warnHTML(d);
}

async function regenerate(): Promise<void> {
  const b = $<HTMLButtonElement>('#rfRegen');
  if (b) {
    b.disabled = true;
    b.textContent = T('Reading the PRD…', '讀取 PRD 中…');
  }
  try {
    // The PRD pages are read before the round starts: the stream stays to hear it, even with the page hidden.
    const r = await holdingStream(() => api<{ notes: string[] }>('POST', 'api/prd/regenerate', { lang: document.documentElement.lang }));
    closeRefs();
    for (const n of r.notes) toast(n);
  } catch (e) {
    toast((e as Error).message);
    if (b) {
      b.disabled = false;
      b.textContent = T('Regenerate', 'Regenerate / 重新產生');
    }
  }
}

let busy = false;
/** A change to the references (POST, PATCH or DELETE api/refs); the page's copy and the open modal follow. */
export async function edit(method: string, b: Record<string, unknown>): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const r = await api<{ refs: DocView['refs'] }>(method, 'api/refs', b);
    if (S.data) {
      S.data.refs = r.refs;
      lists(S.data);
    }
    // The PRD box depends on the doc's prd view, which the doc event brings.
    if (method === 'POST' && b.url) ($('#rfUrl') as HTMLInputElement).value = '';
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  } finally {
    busy = false;
  }
}

/** Review changes: the round runs on the page, so the dialog goes. */
export async function startReview(url: string): Promise<void> {
  closeRefs();
  try {
    await api('POST', 'api/refs/review', { url, lang: document.documentElement.lang });
  } catch (e) {
    toast(whyRefused(e, T('The agent is working; review the change when it is done', 'agent 正在處理，等它結束再檢視改動')));
  }
}

async function check(): Promise<void> {
  try {
    // The check's progress and results come with refs:changed, which can arrive before this answer.
    await api('POST', 'api/refs/check', {});
  } catch (e) {
    toast(whyRefused(e, T('The followed pages are being checked already', '追蹤的頁面正在檢查中')));
  }
}

function render(d: DocView): void {
  const m = $('#rfModal');
  if (!m) return;
  m.innerHTML = body(d);
  $('#rfDone').onclick = closeRefs;
  ($('#rfAdd') as HTMLFormElement).onsubmit = e => {
    e.preventDefault();
    const url = ($('#rfUrl') as HTMLInputElement).value.trim();
    if (url) void edit('POST', { url, prd: ($('#rfPrd') as HTMLInputElement).checked });
  };
  m.onclick = e => {
    const t = e.target as Element;
    const more = t.closest<HTMLElement>('[data-more]');
    for (const menu of m.querySelectorAll<HTMLElement>('.rf-more .popmenu')) if (menu !== more?.nextElementSibling) menu.hidden = true;
    if (more) {
      const menu = more.nextElementSibling as HTMLElement;
      menu.hidden = !menu.hidden;
      return;
    }
    const follow = t.closest<HTMLElement>('[data-follow]');
    if (follow) return void edit('PATCH', { url: follow.dataset.follow, follow: follow.dataset.on === '1' });
    const again = t.closest<HTMLElement>('[data-reread]');
    if (again) return void reread(again.dataset.reread!);
    const open = t.closest<HTMLElement>('[data-open]');
    if (open) return void window.open(open.dataset.open!, '_blank', 'noopener');
    const review = t.closest<HTMLElement>('[data-review]');
    if (review) return void startReview(review.dataset.review!);
    if (t.closest('#rfCheck')) return void check();
    const del = t.closest<HTMLElement>('[data-del]');
    if (del) return void edit('DELETE', { url: del.dataset.del });
    const repo = t.closest<HTMLElement>('[data-repo]');
    if (repo) return void edit('DELETE', { folder: repo.dataset.repo, branch: repo.dataset.branch });
    const role = t.closest<HTMLElement>('[data-role]');
    if (role) return void edit('PATCH', { url: role.dataset.role, role: role.dataset.next || null });
    if (t.closest('#rfNotNow')) {
      notNow = true;
      $('#rfWarn').innerHTML = '';
    } else if (t.closest('#rfRegen')) void regenerate();
  };
}

export function openRefs(d: DocView): void {
  closePopover();
  notNow = false;
  $('#modalRoot').innerHTML = `<div class="scrim" id="scrim"><div class="rf-modal" id="rfModal" role="dialog" aria-modal="true" aria-label="References"></div></div>`;
  $('#scrim').onclick = e => {
    if ((e.target as Element).id === 'scrim') closeRefs();
  };
  render(d);
  // The page's own keys leave a focused field alone, so Escape is caught here.
  $('#rfModal').onkeydown = e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeRefs();
    }
  };
  ($('#rfUrl') as HTMLInputElement).focus();
}

/** The modal shows what the page last heard: a doc event redraws it. */
export function refreshRefs(): void {
  if (S.data) lists(S.data);
}

export function closeRefs(): void {
  $('#modalRoot').innerHTML = '';
}
