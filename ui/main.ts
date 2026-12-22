// The Specfit page: design.md as five views (Prose, Flow, Sequence, ER, API), ported
// from prototype/index.html onto the real model. The server owns every write;
// the page asks it (comments, prose edits, undo / redo, layout, apply) and redraws when
// the file watcher says design.md changed, keeping the view and the scroll position.
//
// An apply round (⇧A) runs on the server; the page follows it over SSE: a progress
// strip with the agent's latest line, the views redrawn from the agent's working copy
// as a marked preview (comment mode stays on; new comments wait for the next round),
// then the committed version with its marks, ghosts and changes, or the reason it failed.
// A chat message (ui/chat.ts, `A`) is the same kind of round: the edit pill and the
// live preview while it runs, the conversation for its steps and its reply.

import { isBlock, plainTitle, type ApiBlock, type ErdBlock, type FlowBlock, type RedisBlock, type SeqBlock } from '../src/model.ts';
import type { Issue } from '../src/check.ts';
import {
  closePopover,
  commitOrClose,
  curPane,
  editFromDot,
  findEl,
  hideHover,
  initCommentMode,
  innerOf,
  placePopover,
  popOpen,
  relRect,
  renderDots,
  renderModeBar,
  setCommenting,
} from './comment-mode.ts';
import { chatFailed, curAgent, failureHTML, initChat, liveLine, loadChat, onChatInfo, openChat, renderCtx, type RoundFailure } from './chat.ts';
import { initPerms, onPerms } from './agent-steps.ts';
import { initDiscuss, loadDiscuss, onDiscuss, showLit, showPoint } from './discuss.ts';
import { closeExport, exportOpen, openExport } from './export-modal.ts';
import { openRefs, refreshRefs } from './refs-modal.ts';
import { initTree, loadContext, loadTree, placeTree, renderTree, setTree } from './file-tree.ts';
import { forgetFiles, initFileView, nodeHead, nodeHTML } from './file-view.ts';
import { initScopeCard, noDesignYet, prdSubtitle } from './scope-card.ts';
import { getLang, T, Tf } from './i18n.ts';
import { langMenu, pickLang, wireLang } from './lang.ts';
import { drawMermaid, onTheme } from './mermaid.ts';
import { initTheme, themeButton, toggleTheme } from './theme.ts';
import { enableTableDrag } from './layout-er.ts';
import { fitSide, initSideWidth, inWhole, setWhole, sideActsHTML } from './side-width.ts';
import { focusCard, initSide, redo, renderSide, setSide, undo } from './side.ts';
import { api, counters, holdingStream, stream, DIAGRAM, fromCodeOf, fullLabel, hooks, liveComments, noteText, pageName, points, REG, S, shown, statusOf, UI, updated, VIEWS, viewName, viewOf, type ChatInfo, type ChatRound, type DocView, type ImportRound, type LivePreview, type PermItem, type RC, type Round, type ViewId } from './state.ts';
import { $, $$, copyText, esc, isEnter, reduced, store, toast } from './util.ts';
import { fillSignatures, copyStore, renderApiBlock, resetApiStore } from './views/api.ts';
import { renderBlocks } from './views/common.ts';
import { renderErBlock } from './views/er.ts';
import { layoutRedis, renderRedisBlock } from './views/redis.ts';
import { renderFlowBlock } from './views/flow.ts';
import { initAppendix } from './views/appendix.ts';
import { renderProse } from './views/prose.ts';
import { renderSeqBlock } from './views/seq.ts';

/** How often the followed pages and issues are checked while the design is open. */
const CHECK_EVERY_MS = 30 * 60 * 1000;

/* ================= skeleton ================= */

const ICONS: Record<ViewId, string> = {
  prose: '<svg viewBox="0 0 20 20"><path d="M4 5h12M4 9h12M4 13h8"/></svg>',
  flow: '<svg viewBox="0 0 20 20"><rect x="1.8" y="7" width="5.5" height="6" rx="1.8"/><rect x="12.7" y="7" width="5.5" height="6" rx="1.8"/><path d="M7.3 10h5.4"/></svg>',
  seq: '<svg viewBox="0 0 20 20"><path d="M5 3v14M15 3v14" stroke-dasharray="2 2.2"/><path d="M5 7.5h9M15 12.5H6"/></svg>',
  er: '<svg viewBox="0 0 20 20"><rect x="3" y="3" width="14" height="14" rx="2.5"/><path d="M3 7.5h14M3 12h14"/></svg>',
  api: '<svg viewBox="0 0 20 20"><path d="M7 4c-2 0-2 1.5-2 3s-1 3-2 3c1 0 2 1.5 2 3s0 3 2 3M13 4c2 0 2 1.5 2 3s1 3 2 3c-1 0-2 1.5-2 3s0 3-2 3"/></svg>',
  redis: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>',
};

function skeleton(d: DocView): string {
  const marker = (id: string) => `<marker id="ah-${id}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ah-${id}" d="M0 0L10 5L0 10z"/></marker>`;
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${['n', 'new', 'mod', 'bad'].map(marker).join('')}</defs></svg>
<header class="top">
  <div class="brand">
    <a class="wordmark" href="../../" title="${esc(T('All designs', '所有設計'))}"><span class="logo" aria-hidden="true"></span>Specfit</a>
    <span class="brand-sep" aria-hidden="true"></span>
    <div class="doc-id"><div class="title" id="docTitle">${esc(plainTitle(d.doc.title) || d.name)}</div><div class="path" id="docSub" title="${esc(d.path)}">${esc(d.path)}</div></div>
  </div>
  <div class="status" id="status"></div>
  <div class="actions">
    <button class="btn agentbtn" id="btnAgent" title="${esc(T('Chat with the agent (A)', '和 agent 對話（A）'))}">✳ Agent</button>
    <button class="btn" id="btnComment" title="${esc(T('Comment mode (C)', '評論模式（C）'))}">✎ ${T('Comment', '評論')} <kbd>C</kbd></button>
    <button class="btn primary" id="btnApply" title="${esc(T('Hand the open comments to the agent (⇧A)', '把待套用的評論一次交給 agent（⇧A）'))}"><span class="bl">${T('Apply comments', '套用評論')}</span> <span class="count" id="applyCount"></span> <kbd>⇧A</kbd></button>
    <button class="btn" id="btnRefs" title="${esc(T('Pages, Figma files and repos this design comes from', '這份設計參考的頁面、Figma 與倉庫'))}"></button>
    <button class="btn" id="btnExport" title="${esc(T('Export (E)', '匯出（E）'))}">${T('Export', '匯出')} <kbd>E</kbd></button>
    <button class="btn icon" id="btnHelp" aria-label="${esc(T('Keys and how to', '快捷鍵與用法'))}" title="${esc(T('Keys and how to (?)', '快捷鍵與用法（?）'))}">?</button>
    ${langMenu(getLang())}
    ${themeButton(esc(T('Light or dark', '切換深淺色')))}
  </div>
</header>
<nav class="rail" id="rail" aria-label="${esc(T('Views', '視圖'))}"></nav>
<main class="stage" id="stage">
  <div id="agentWarn" class="strip agent-warn" hidden role="note"></div>
  <div id="applyMsg" class="strip apply-msg" hidden role="alert"></div>
  <div id="roundWarn" class="strip agent-warn round-warn" hidden role="note"></div>
  <div id="previewBanner" class="strip preview-banner" hidden></div>
  <div id="coach" class="strip coach" hidden></div>
  <div id="modeBar" class="strip modebar" hidden role="status"></div>
  <div class="view-head">
    <h2 id="viewTitle"></h2>
    <span class="blk" id="viewBlock"></span>
    <div class="legend" id="legend">
      <span><i class="lg-c"></i>${T('Comment', '評論')}</span>
      <span><i class="lg-n"></i>${T('Added', '新增')}</span>
      <span><i class="lg-m"></i>${T('Changed', '修改')}</span>
      <span><i class="lg-d"></i>${T('Removed', '刪除')}</span>
      <span><i class="lg-b"></i>${T('Inconsistent', '不一致')}</span>
      <span id="lgFrom" hidden><i class="lg-f"></i>${T('From code', '來自程式碼')}</span>
    </div>
    <button class="btn sm" id="btnClearMarks" hidden title="${esc(T('Take the green / amber marks off the diagrams', '拿掉圖上的綠 / 黃標示'))}">${T('Clear marks', '清除標示')}</button>
    <div class="zoom" id="zoom" hidden>
      <button data-zoom="out" title="${esc(T('Zoom out (-)', '縮小（-）'))}" aria-label="${esc(T('Zoom out', '縮小'))}">−</button>
      <button data-zoom="fit" class="zl" id="zoomLabel" title="${esc(T('Fit the width (0)', '適合寬度（0）'))}">${T('Fit', '適合')}</button>
      <button data-zoom="in" title="${esc(T('Zoom in (+)', '放大（+）'))}" aria-label="${esc(T('Zoom in', '放大'))}">+</button>
    </div>
    <button class="btn sm" id="btnMax"></button>
  </div>
  <div class="mid">
  <div class="edit-pill" id="editPill" hidden role="status"></div>
  <div class="panes" id="panes">
    ${VIEWS.map(v => `<section class="pane${DIAGRAM[v.id] && v.id !== 'redis' ? ' dia' : ''}" data-view="${v.id}"><div class="pane-inner"><div class="content"></div><div class="overlay"></div></div></section>`).join('\n    ')}
  </div>
  <div class="related-hint" id="relHint" hidden></div>
  </div>
  <section class="dstrip" id="discStrip" hidden aria-label="${esc(T('The question in discussion', '正在談的問題'))}"></section>
</main>
<div class="side-grip" id="sideGrip" role="separator" tabindex="0" aria-orientation="vertical" aria-controls="side" aria-label="${esc(T('Width of the panel', '面板寬度'))}"></div>
<aside class="side" id="side" aria-label="${esc(T('Discussion, chat, comments and changes', '討論、對話、評論與改動'))}">
  <div class="tabs">
    <button class="tab" data-tab="discuss" title="${esc(T('Discuss (D)', '討論（D）'))}">${T('Discuss', '討論')} <span class="tc" id="tcDiscuss"></span></button>
    <button class="tab" data-tab="chat">${T('Chat', '對話')}</button>
    <button class="tab" data-tab="comments">${T('Comments', '評論')} <span class="tc" id="tcComments">0</span></button>
    <button class="tab" data-tab="changes" title="${esc(T('This round', '本輪改動'))}"><span class="tl">${T('This round', '本輪改動')}</span><span class="ts">${T('Round', '本輪')}</span> <span class="tc" id="tcChanges">0</span></button>
    ${sideActsHTML()}
  </div>
  <div class="side-body" id="sideBody"></div>
  <div class="dfoot" id="discFoot" hidden></div>
  <div class="composer" id="composer" hidden>
    <div class="chat-wait" id="chatWait" hidden></div>
    <div class="ctxchips" id="ctxChips"></div>
    <div class="cbox"><textarea id="chatIn" rows="1" aria-label="${esc(T('Chat with the agent', '和 agent 對話'))}"></textarea><button class="send stop" id="chatStop" hidden aria-label="${esc(T('Stop the agent', '停止 agent'))}" title="${esc(T('Stop; nothing of this reply is kept (Esc in the empty input)', '停止，這一則的改動都不留（輸入框空著時按 Esc）'))}"><i></i></button><button class="send" id="chatSend" aria-label="${esc(T('Send', '送出'))}" title="${esc(T('Send (Enter)', '送出（Enter）'))}">↑</button></div>
  </div>
</aside>
<section class="dtalk" id="discTalk" hidden aria-label="${esc(T('Talk about this question', '討論這一題'))}"></section>`;
}

function overlays(): string {
  return `<div class="popover" id="popover" hidden role="dialog" aria-label="${esc(T('Comment', '評論'))}">
  <div class="pop-target"><span class="pt-k" id="popKind"></span><span id="popTarget"></span></div>
  <textarea id="popText" rows="2"></textarea>
  <div class="pop-row">
    <span class="hint" id="popHint"><span class="only-key">${T('Enter saves · Shift+Enter new line · Esc cancels', 'Enter 儲存 · Shift+Enter 換行 · Esc 取消')}</span></span>
    <button class="lnk-del" id="popDel" hidden>${T('Delete', '刪除')}</button>
    <button class="btn" id="popAsk" title="${esc(T('Ask the agent about this now (⌘Enter)', '現在就問 agent（⌘Enter）'))}">${T('Ask the agent', '問 agent')}</button>
    <button class="btn primary" id="popSave">${T('Save', '儲存')}</button>
  </div>
</div>
<div class="help" id="help" hidden role="dialog" aria-label="${esc(T('Keys and how to', '快捷鍵與用法'))}">
  <h4>${T('How to', '怎麼用')}</h4>
  <p class="how">${T(
    'Circle, then change in one go: press <kbd>C</kbd>, circle elements and leave a line on each, then press <kbd>⇧</kbd><kbd>A</kbd> to apply them all. Small wording changes: double-click a paragraph in 原文 and type.',
    '先圈再一次改：按 <kbd>C</kbd> 圈元素留言，圈完按 <kbd>⇧</kbd><kbd>A</kbd> 一次套用。小改字：在原文雙擊段落直接改。',
  )}</p>
  <dl>
    <dt><kbd>D</kbd></dt><dd>${T('Discuss: the agent asks you, and what you settle becomes comments', '討論：agent 反問你，談定了再變成評論')}</dd>
    <dt><kbd>C</kbd></dt><dd>${T('Comment mode on / off', '進入 / 離開評論模式')}</dd>
    <dt><kbd>Enter</kbd></dt><dd>${T('Save the comment (<kbd>⇧</kbd><kbd>Enter</kbd> for a new line)', '儲存評論（<kbd>⇧</kbd><kbd>Enter</kbd> 換行）')}</dd>
    <dt><kbd>Esc</kbd></dt><dd>${T('Cancel typing; again to leave comment mode', '取消輸入；再按一次離開評論模式')}</dd>
    <dt><kbd>A</kbd></dt><dd>${T('Chat with the agent; <kbd>Esc</kbd> in the empty input stops it', '和 agent 對話；輸入框空著時按 <kbd>Esc</kbd> 停止它')}</dd>
    <dt><kbd>⇧</kbd><kbd>A</kbd></dt><dd>${T('Apply the comments', '套用評論')}</dd>
    <dt><kbd>Z</kbd> / <kbd>⇧</kbd><kbd>Z</kbd></dt><dd>${T('Undo / redo a version', '撤銷 / 重做一版')}</dd>
    <dt><kbd>1</kbd>–<kbd>6</kbd></dt><dd>${T('Prose · Flow · Sequence · ER · API · Redis (when the design has a Redis block)', '原文 · 流程 · Sequence · ER · API · Redis（設計有 Redis 區塊時）')}</dd>
    <dt><kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd></dt><dd>${T('Zoom in · out · fit the width or 100% (or ⌘ / Ctrl + wheel)', '放大 · 縮小 · 適合寬度或 100%（或 ⌘ / Ctrl + 滾輪）')}</dd>
    <dt><kbd>F</kbd></dt><dd>${T('The middle on the whole window; again or <kbd>Esc</kbd> to leave', '中間放大到整個視窗；再按一次或 <kbd>Esc</kbd> 離開')}</dd>
    <dt><kbd>E</kbd></dt><dd>${T('Export', '匯出')}</dd>
    <dt><kbd>?</kbd></dt><dd>${T('This card', '打開這張說明')}</dd>
  </dl>
  <div class="foot">${T(
    'Click a numbered dot to edit its comment. Outside comment mode, clicking an element pins what it touches in the other views. Drag an ER table to move it.',
    '點圖上的編號圓點可以改評論。不在評論模式時，點元素會釘選它在其他視圖的相關元素。ER 的表可以拖動排版。',
  )}</div>
</div>
<div id="modalRoot"></div>
<div class="vh" id="discSay" aria-live="polite"></div>
<div class="toasts" id="toasts" aria-live="polite"></div>`;
}

/* ================= render ================= */

const panes = {} as Record<ViewId, HTMLElement>;
const narrowNow = () => {
  const w = $('#panes').clientWidth;
  return w > 0 && w < 620;
};
const phoneLayout = () => matchMedia('(max-width: 860px)').matches;
const blocksOf = <K extends string>(d: DocView, kind: K) => d.doc.nodes.filter(isBlock).filter(b => b.kind === kind);

function issuesBy(list: Issue[]): Map<string, Issue[]> {
  const m = new Map<string, Issue[]>();
  for (const i of list) m.set(i.target, [...(m.get(i.target) ?? []), i]);
  return m;
}
/** Distinct inconsistencies, placeholders aside. */
const realIssues = (d: DocView) => d.issues.filter(i => !i.placeholderFor);
const issueCount = (d: DocView) => new Set(realIssues(d).map(i => `${i.target}|${i.key}`)).size;

function renderView(v: ViewId, rc: RC): string {
  switch (v) {
    case 'prose':
      return renderProse(rc);
    case 'flow':
      return renderBlocks<FlowBlock>(rc, v, 'flow', renderFlowBlock);
    case 'seq':
      return renderBlocks<SeqBlock>(rc, v, 'sequence', renderSeqBlock);
    case 'er':
      return renderBlocks<ErdBlock>(rc, v, 'erd', renderErBlock);
    case 'api': {
      resetApiStore();
      let i = 0;
      return renderBlocks<ApiBlock>(rc, v, 'openapi', (r, b) => renderApiBlock(r, b, i++));
    }
    case 'redis':
      return renderBlocks<RedisBlock>(rc, v, 'redis', renderRedisBlock);
  }
}

function contextFor(d: DocView): RC {
  // The working copy shows what the agent changed so far; an old version shows no marks.
  const marks = S.preview || (!S.live && UI.marksCleared === d.version) ? {} : d.diff;
  return { data: d, diff: marks, issues: issuesBy(d.issues), issueList: d.issues, animIdx: 0, version: d.version, narrow: UI.narrow, preview: !!(S.preview || S.live), fromCode: fromCodeOf(d.doc) };
}

const drawDiagrams = () => void drawMermaid($('.content', panes.prose), () => requestAnimationFrame(renderOverlay));

function renderPane(v: ViewId): void {
  const d = shown();
  if (!d) return;
  const content = $('.content', panes[v]);
  if (v === 'prose' && UI.node) {
    content.innerHTML = nodeHTML(UI.node, () => {
      if (!UI.node) return;
      renderPane('prose');
      requestAnimationFrame(renderOverlay);
    });
    drawDiagrams();
    return;
  }
  const rc = contextFor(d);
  content.innerHTML = renderView(v, rc);
  if (v === 'api') fillSignatures(rc, content);
  if (v === 'redis') {
    layRedis();
    // Comment dots sit over the page: a sideways scroll inside the diagram's own box moves them too.
    for (const box of $$<HTMLElement>('.rvscroll', content)) box.addEventListener('scroll', () => requestAnimationFrame(renderOverlay), { passive: true });
  }
  if (v === 'prose') drawDiagrams();
  const paste = v === 'prose' ? content.querySelector<HTMLTextAreaElement>('#importPaste') : null;
  if (paste) {
    paste.value = importDraft;
    content.querySelector<HTMLInputElement>('#importAddr')!.value = importAddr;
    showImportNote();
  }
}

/** Lays out the Redis diagrams not placed yet, when their pane shows: a hidden one has nothing to measure. */
function layRedis(): void {
  const d = shown();
  if (!d || UI.view !== 'redis' || !panes.redis?.classList.contains('show')) return;
  layoutRedis(contextFor(d), $('.content', panes.redis), () => {
    if (UI.view !== 'redis') return;
    applyZoom('redis');
    renderOverlay();
  });
}

/** Redraws everything; `side: false` leaves the side panel alone (a preview of the working copy changes nothing there). */
function renderAll(opts: { side?: boolean } = {}): void {
  const d = shown();
  if (!d) return;
  const pe = $('#panes');
  const keep = { top: pe.scrollTop, left: pe.scrollLeft, win: window.scrollY };
  REG.clear();
  UI.narrow = narrowNow();
  for (const v of VIEWS) {
    renderPane(v.id);
    const content = $('.content', panes[v.id]);
    content.classList.remove('anim');
    if (!S.preview && !S.live && UI.animVersion === d.version && UI.animSeen[v.id] !== d.version && v.id === UI.view) {
      content.classList.add('anim');
      UI.animSeen[v.id] = d.version;
    }
  }
  $('#docTitle').textContent = plainTitle(d.doc.title) || d.name;
  const sub = prdSubtitle();
  $('#docSub').textContent = sub ?? d.path;
  $('#docSub').classList.toggle('prd-sub', sub !== null);
  $('#rail').classList.toggle('dim', noDesignYet(d.prd));
  $('#btnRefs').innerHTML = `<span class="rf-l">References · </span><span class="rf-n">${d.refs.pages.length + d.refs.repos.length}</span>`;
  $('#lgFrom').hidden = !fromCodeOf(d.doc).size;
  UI.relKey = null;
  applyRel();
  markSel();
  renderTop();
  renderRail();
  if (opts.side !== false) renderSide();
  renderLit();
  renderBanner();
  renderPill();
  renderCoach();
  renderModeBar();
  renderMarks();
  renderHead();
  applyZoom(UI.view);
  pe.scrollTop = keep.top;
  pe.scrollLeft = keep.left;
  if (phoneLayout()) window.scrollTo(0, keep.win);
  requestAnimationFrame(renderOverlay);
}

function renderHead(): void {
  const d = shown();
  const view = VIEWS.find(x => x.id === UI.view)!;
  if (UI.view === 'prose' && UI.node) {
    const h = nodeHead(UI.node);
    $('#viewTitle').textContent = h.title;
    $('#viewBlock').textContent = h.sub;
    return;
  }
  $('#viewTitle').textContent = viewName(UI.view);
  const blocks = d && view.kind !== 'prose' ? blocksOf(d, view.kind) : [];
  $('#viewBlock').textContent =
    view.kind === 'prose' ? 'design.md' : blocks.map(b => `${b.kind} id=${b.id}${b.kind === 'erd' ? ' · DBML' : b.kind === 'openapi' ? ' · OpenAPI 3.1' : ''}`).join(' · ');
}

function renderOverlay(): void {
  renderDots();
  drawGhosts();
}

/* ---------- deletion ghosts: a removed element shows dashed and struck through for a few seconds ---------- */

interface Ghost {
  target: string;
  view: ViewId;
  html: string;
  svg?: { w: number; h: number; narrow: boolean };
  prev?: string;
  parent?: string;
  node?: Element;
  tag?: HTMLElement;
  drawn?: boolean;
}
let ghosts: Ghost[] = [];

function clearGhosts(): void {
  ghosts.forEach(g => {
    g.node?.remove();
    g.tag?.remove();
  });
  ghosts = [];
}

/** Ghosts of `removed`, cut from a render of `before` (the version they were removed from) off the page. */
function captureGhosts(removed: string[], before: DocView): void {
  clearGhosts();
  const drawn: Partial<Record<ViewId, HTMLElement>> = {};
  const offPage = (v: ViewId) => {
    if (!drawn[v]) {
      const box = document.createElement('div');
      box.innerHTML = renderView(v, { ...contextFor(before), diff: {}, preview: true });
      drawn[v] = box;
    }
    return drawn[v];
  };
  // A removed table takes its fields with it: one ghost, not one per field.
  const inside = (t: string) => removed.some(r => r !== t && (t.startsWith(`${r}.`) || t.startsWith(`${r}@`)));
  for (const t of removed.filter(x => !inside(x))) {
    const view = viewOf(t);
    const el = findEl(offPage(view), t);
    if (!el) continue;
    const html = el.outerHTML.replace(/ data-eid=/g, ' data-geid=').replace(/ style="--i:\d+"/g, '');
    if (el instanceof SVGElement) {
      const svg = el.closest('svg.diagram') as SVGSVGElement | null;
      if (!svg) continue;
      ghosts.push({ target: t, view, html, svg: { w: Number(svg.dataset.w), h: Number(svg.dataset.h), narrow: UI.narrow } });
    } else {
      let prev = el.previousElementSibling as HTMLElement | null;
      while (prev && !prev.dataset.eid) prev = prev.previousElementSibling as HTMLElement | null;
      const parent = el.parentElement?.closest<HTMLElement>('[data-eid]');
      ghosts.push({ target: t, view, html, prev: prev?.dataset.eid, parent: parent?.dataset.eid });
    }
  }
}

function drawGhosts(): void {
  if (S.preview || S.live) return;
  const pane = curPane();
  const inner = innerOf(pane);
  const ov = $('.overlay', pane);
  for (const g of ghosts) {
    if (g.view !== UI.view || g.drawn) continue;
    if (g.svg) {
      const svg = $('svg.diagram', pane);
      if (!svg || g.svg.narrow !== UI.narrow) continue;
      g.drawn = true;
      const r = relRect(svg, inner);
      const sc = r.w / Number(svg.dataset.w);
      const gs = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      gs.setAttribute('class', 'diagram ghost-svg');
      gs.setAttribute('viewBox', `0 0 ${g.svg.w} ${g.svg.h}`);
      gs.setAttribute('aria-hidden', 'true');
      Object.assign(gs.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${g.svg.w * sc}px`, height: `${g.svg.h * sc}px` });
      gs.innerHTML = g.html;
      ov.appendChild(gs);
      g.node = gs;
      const first = gs.firstElementChild as SVGGraphicsElement | null;
      if (first) {
        const bb = first.getBBox();
        const tag = document.createElement('div');
        tag.className = 'ghost-tag';
        tag.textContent = T('Removed', '已刪除');
        ov.appendChild(tag);
        const lx = r.x + bb.x * sc - tag.offsetWidth - 6;
        Object.assign(tag.style, {
          left: `${lx >= 2 ? lx : Math.min(r.x + (bb.x + bb.width) * sc + 6, inner.scrollWidth - tag.offsetWidth - 2)}px`,
          top: `${Math.max(2, r.y + (bb.y + bb.height / 2) * sc - tag.offsetHeight / 2)}px`,
        });
        g.tag = tag;
      }
    } else {
      const prev = g.prev ? findEl(pane, g.prev) : null;
      const parent = g.parent ? findEl(pane, g.parent) : null;
      if (!prev && !parent) continue;
      g.drawn = true;
      const t = document.createElement('template');
      t.innerHTML = g.html.trim();
      const node = t.content.firstElementChild as HTMLElement;
      node.classList.add('ghost-html');
      node.classList.remove('st-new', 'st-mod', 'rel', 'pinsrc');
      node.style.maxHeight = '600px';
      if (prev) prev.after(node);
      else parent!.prepend(node);
      g.node = node;
    }
    setTimeout(() => {
      g.node?.remove();
      g.tag?.remove();
    }, 4800);
  }
}

/* ================= views, hash, zoom ================= */

function switchView(v: ViewId, fromHash = false): void {
  if (!panes[v]) return;
  UI.view = v;
  // Any view, Document too, shows the design: a node of the tree is left.
  if (UI.node) {
    UI.node = null;
    renderPane('prose');
  }
  if (!fromHash) setHash(v);
  for (const id of VIEWS) panes[id.id].classList.toggle('show', id.id === v);
  renderHead();
  const d = shown();
  const content = $('.content', panes[v]);
  if (d && !S.preview && UI.animVersion === d.version && UI.animSeen[v] !== d.version) {
    content.classList.remove('anim');
    void content.offsetWidth;
    content.classList.add('anim');
    UI.animSeen[v] = d.version;
  }
  renderRail();
  hideHover();
  if (v === 'redis') layRedis();
  applyZoom(v);
  requestAnimationFrame(renderOverlay);
}

function viewFromHash(): ViewId | null {
  let h = '';
  try {
    h = decodeURIComponent(location.hash.slice(1));
  } catch {
    // a malformed hash names no view
  }
  return VIEWS.find(x => x.hash === h)?.id ?? null;
}

function setHash(v: ViewId): void {
  const h = `#${VIEWS.find(x => x.id === v)!.hash}`;
  if (location.hash === h) return;
  try {
    history.replaceState(null, '', h);
  } catch {
    location.hash = h;
  }
}

/** The diagrams of a view; the ghost of a removed element is not one. */
const svgsOf = (v: ViewId) => $$<SVGSVGElement>('svg.diagram:not(.ghost-svg)', panes[v]);
/** The Redis diagrams that are laid out: HTML boxes, scaled as a whole inside a box of their own that scrolls. */
const rvsOf = (v: ViewId) => $$<HTMLElement>('.rvwrap[data-w]', panes[v]);
/** The Redis view shows in the rail only when the design has a Redis block. */
const hasRedis = () => !!shown()?.doc.nodes.some(n => isBlock(n) && n.kind === 'redis');
const shownView = (v: ViewId) => v !== 'redis' || UI.view === 'redis' || hasRedis();
/** The view a hash names, but Redis only when the design has a Redis block: otherwise Document. */
const hashView = (): ViewId | null => {
  const v = viewFromHash();
  return v === 'redis' && !hasRedis() ? 'prose' : v;
};
/** Document and API scale their text and wrap again; a diagram scales as a whole. */
const zoomRange = (v: ViewId) => (DIAGRAM[v] ? [0.25, 3] : [0.8, 2]) as [number, number];
const clampZoom = (v: ViewId, z: number) => Math.max(zoomRange(v)[0], Math.min(zoomRange(v)[1], z));

/** Each view's zoom, the same for every design. */
function readZoom(): void {
  try {
    const kept = JSON.parse(store.get('sf-zoom') ?? '{}') as Partial<Record<ViewId, unknown>> | null;
    for (const { id } of VIEWS) {
      const z = kept?.[id];
      if (typeof z === 'number') UI.zoom[id] = clampZoom(id, z);
    }
  } catch {
    // not ours: every view starts at its own size
  }
}

/** Nothing set: a diagram at the width there is, up to 100%, or 200% when the middle has the window; text at 100%. */
function fitScale(v: ViewId): number {
  const svgs = svgsOf(v);
  const rvs = rvsOf(v);
  if (rvs.length) return Math.max(0.2, Math.min(UI.max ? 2 : 1, ...rvs.map(w => (w.parentElement!.clientWidth - 2) / Number(w.dataset.w))));
  if (!DIAGRAM[v] || !svgs.length) return 1;
  const cs = getComputedStyle(innerOf(panes[v]));
  const avail = $('#panes').clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
  return Math.max(0.2, Math.min(UI.max ? 2 : 1, ...svgs.map(s => avail / Number(s.dataset.w))));
}

/** Does `change`, and keeps what is at height `y` on the screen (default: the top of the middle) where it was in the middle. */
function holding(change: () => void, y?: number): void {
  const pe = $('#panes');
  // At its very top, it stays there.
  if (y === undefined && pe.scrollTop === 0 && pe.getBoundingClientRect().top >= 0) return change();
  const edge = () => Math.max(0, pe.getBoundingClientRect().top);
  const e0 = edge();
  const at = y ?? e0;
  const el = $$<HTMLElement>('[data-eid]', curPane()).find(e => e.getBoundingClientRect().bottom > at);
  const r = el?.getBoundingClientRect();
  change();
  const now = el && findEl(curPane(), el.dataset.eid!)?.getBoundingClientRect();
  if (!r || !now) return;
  // The point inside the element, or the gap above it.
  const inside = at > r.top ? -((at - r.top) / r.height) * now.height : r.top - at;
  const by = now.top - (at - e0 + edge()) - inside;
  if (phoneLayout() && !UI.max) window.scrollBy(0, by);
  else pe.scrollTop += by;
}

function applyZoom(v: ViewId, anchor?: { x: number; y: number }): void {
  const svgs = svgsOf(v);
  const pe = $('#panes');
  const fit = (UI.fit[v] = fitScale(v));
  const z = UI.zoom[v] || fit;
  const rvs = rvsOf(v);
  if (!DIAGRAM[v]) $('.content', panes[v]).style.zoom = String(z);
  else if (rvs.length) {
    // Only the diagram's own box scrolls sideways; the page keeps its width.
    pe.classList.remove('zoomed');
    const first = rvs[0]!;
    const before = anchor ? first.getBoundingClientRect() : null;
    for (const w of rvs) {
      w.style.width = `${Number(w.dataset.w) * z}px`;
      w.style.height = `${Number(w.dataset.h) * z}px`;
      (w.firstElementChild as HTMLElement).style.transform = `scale(${z})`;
    }
    if (anchor && before?.width) {
      const after = first.getBoundingClientRect();
      first.parentElement!.scrollLeft += after.left + ((anchor.x - before.left) / before.width) * after.width - anchor.x;
      pe.scrollTop += after.top + ((anchor.y - before.top) / before.height) * after.height - anchor.y;
    }
  } else if (svgs.length && panes[v].classList.contains('show')) {
    const first = svgs[0]!;
    const before = anchor ? first.getBoundingClientRect() : null;
    for (const svg of svgs) {
      svg.style.width = `${Number(svg.dataset.w) * z}px`;
      svg.style.height = `${Number(svg.dataset.h) * z}px`;
    }
    pe.classList.toggle('zoomed', z > fit + 0.001);
    if (anchor && before?.width) {
      const after = first.getBoundingClientRect();
      pe.scrollLeft += after.left + ((anchor.x - before.left) / before.width) * after.width - anchor.x;
      pe.scrollTop += after.top + ((anchor.y - before.top) / before.height) * after.height - anchor.y;
    }
  }
  if (v !== UI.view) return;
  const has = canZoom(v);
  $('#zoom').hidden = !has;
  if (!DIAGRAM[v] || !has) pe.classList.remove('zoomed');
  const zl = $('#zoomLabel');
  const pct = `${Math.round(z * 100)}%`;
  zl.textContent = UI.zoom[v] || !DIAGRAM[v] ? pct : `${T('Fit', '適合')} ${pct}`;
  zl.classList.toggle('fit', !UI.zoom[v]);
  zl.title = !DIAGRAM[v] ? T('Back to 100% (0)', '回到 100%（0）') : UI.zoom[v] ? T('Back to fit (0)', '回到適合寬度（0）') : T('Already fits the width (0)', '已經是適合寬度（0）');
}

const canZoom = (v: ViewId) => !DIAGRAM[v] || svgsOf(v).length > 0 || rvsOf(v).length > 0;

let zoomRaf = 0;
/** The boxes drawn round an element are for the size it had; a ghost still there is drawn again for the new one. */
function dropBoxes(): void {
  for (const g of ghosts) {
    if (!g.svg || !g.node?.isConnected) continue;
    g.node.remove();
    g.tag?.remove();
    g.drawn = false;
  }
  hideHover();
  $$('.fx-pulse').forEach(p => p.remove());
}

/** `z` null: back to fit, or 100%. */
function setZoom(z: number | null, anchor?: { x: number; y: number }): void {
  const v = UI.view;
  UI.zoom[v] = z;
  store.set('sf-zoom', JSON.stringify(UI.zoom));
  dropBoxes();
  if (DIAGRAM[v]) applyZoom(v, anchor);
  else holding(() => applyZoom(v), anchor?.y);
  cancelAnimationFrame(zoomRaf);
  zoomRaf = requestAnimationFrame(() => {
    renderOverlay();
    placePopover();
  });
}

function zoomBy(f: number, anchor?: { x: number; y: number }): void {
  const v = UI.view;
  if (!canZoom(v)) return;
  const fit = fitScale(v);
  const z = clampZoom(v, (UI.zoom[v] || fit) * f);
  // Back near Fit snaps to it; from Fit, a pinch's small steps add up instead of snapping back each time.
  setZoom(UI.zoom[v] && Math.abs(z - fit) < 0.03 ? null : z, anchor);
}

const zoomFit = () => setZoom(null);

/** The middle has another size: the views are drawn for it. */
function relayout(): void {
  if (narrowNow() !== UI.narrow) renderAll();
  else {
    applyZoom(UI.view);
    renderOverlay();
  }
}

/* ---------- the middle on the whole window ---------- */

/** Where the page was when the middle took the window, and where the middle was put then. */
let left: { view: ViewId; top: number; x: number; win: number; side: number; put: number } | null = null;

function setMax(on: boolean): void {
  if (UI.max === on) return;
  const pe = $('#panes');
  const side = $('#sideBody');
  if (on) left = { view: UI.view, top: pe.scrollTop, x: pe.scrollLeft, win: window.scrollY, side: side.scrollTop, put: 0 };
  const untouched = !on && left!.view === UI.view && Math.abs(pe.scrollTop - left!.put) < 2;
  dropBoxes();
  holding(() => {
    UI.max = on;
    $('#app').classList.toggle('max', on);
    document.body.classList.toggle('max', on);
    renderMax();
    renderSide();
    relayout();
  });
  if (on) {
    showLit();
    left!.put = pe.scrollTop;
  } else {
    side.scrollTop = left!.side;
    if (untouched) {
      pe.scrollTo(left!.x, left!.top);
      window.scrollTo(0, left!.win);
    }
  }
  placePopover();
}

function renderMax(): void {
  const b = $('#btnMax');
  const name = UI.max ? T('Leave the whole window (F or Esc)', '離開整個視窗（F 或 Esc）') : T('The middle on the whole window (F)', '中間放大到整個視窗（F）');
  b.title = name;
  b.setAttribute('aria-label', name);
  b.innerHTML = UI.max
    ? `${T('Leave', '離開')} <kbd class="only-key">Esc</kbd>`
    : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/></svg>';
}

/* ================= top bar, rail, versions ================= */

/** Open comments not in the round that is running (so: the next round's). */
const openComments = () => liveComments().filter(c => c.status === 'open' && statusOf(c) !== 'applying');

function renderTop(): void {
  const d = S.data;
  if (!d) return;
  const openN = openComments().length;
  $('#applyCount').textContent = openN ? String(openN) : '';
  const ab = $<HTMLButtonElement>('#btnApply');
  ab.disabled = !!(S.round || S.chat || S.imp);
  $('.bl', ab).textContent = S.round ? T('Applying…', '套用中…') : T('Apply comments', '套用評論');
  const st = $('#status');
  const cb = $<HTMLButtonElement>('#btnComment');
  cb.disabled = !!S.preview;
  cb.title = S.preview ? T('Read-only while previewing an old version', '預覽舊版本時是唯讀的') : T('Comment mode (C)', '評論模式（C）');
  const run = S.round ?? S.imp;
  if (run) {
    if (!$('.agent', st)) {
      st.innerHTML = `<div class="agent" role="status"><div class="agent-top"><b id="agentHead"></b><span class="agent-line" id="agentLine"></span><span class="agent-q" id="agentQ"></span><span class="agent-t" id="agentT"></span></div><div class="bar indet"><i></i></div></div>`;
      tickRound();
    }
    $('#agentHead').textContent = S.round
      ? T(`The agent is applying ${S.round.ids.length} comment${S.round.ids.length === 1 ? '' : 's'}…`, `agent 正在套用 ${S.round.ids.length} 則評論…`)
      : S.imp!.review
        ? Tf('The agent is reviewing the change in {p}…', 'agent 正在檢視 {p} 的改動…', { p: pageName(S.imp!.review) })
        : Tf('The agent is drawing {f} as diagrams…', 'agent 正在把 {f} 畫成圖…', { f: S.imp!.file.replace(/^source\//, '') });
    showLine(run.lines.at(-1) ?? T('Starting…', '啟動中…'), false);
    const q = $('#agentQ');
    const repo = S.imp?.repo ?? [];
    q.textContent = S.round ? (openN ? T(`+${openN} for the next round`, `+${openN} 排進下一輪`) : '') : repo.length ? Tf('reads {n} code files', '參考 {n} 個程式檔', { n: repo.length }) : '';
    q.title = S.round ? '' : repo.map(f => f.replace(/^repo\//, '')).join('\n');
    return;
  }
  const ni = issueCount(d);
  const nc = liveComments().length;
  const np = points().length;
  // Each item after the version carries its own ` · `, so an item the pill has no room for drops out whole
  // (fitStatus); the title holds the whole line.
  const item = (html: string) => `<span class="si"> · ${html}</span>`;
  const items = `<span class="ver">v${d.version}</span>${item(`<span>${esc(T(`${nc} comments`, `${nc} 則評論`))}</span>`)}${np ? item(`<span>${esc(T(`${np} to decide`, `${np} 個待決定`))}</span>`) : ''}${item(
    ni ? `<span class="bad">${esc(T(`${ni} inconsistent`, `${ni} 處不一致`))}</span>` : `<span class="ok">${esc(T('✓ All consistent', '✓ 全部一致'))}</span>`
  )}${updatedHTML(d)}`;
  const line = new DOMParser().parseFromString(items, 'text/html').body.textContent!.replace(/\s+/g, ' ').trim();
  $('#status').innerHTML = `<button class="stat" id="statBtn" title="${esc(`${line}\n${T('Jump to an inconsistency', '跳到不一致處')}`)}">${items}</button>`;
  fitStatus();
}

/** Hides the status pill's items from the right, whole, until the rest fits. */
function fitStatus(): void {
  const btn = document.getElementById('statBtn');
  if (!btn) return;
  const items = [...btn.querySelectorAll<HTMLElement>('.si')];
  for (const i of items) i.classList.remove('gone');
  for (let n = items.length - 1; n >= 0 && btn.scrollWidth > btn.clientWidth; n--) items[n]!.classList.add('gone');
}

/** ` · 1 reference updated`, naming each page and its versions in the tooltip. */
function updatedHTML(d: DocView): string {
  const ups = d.refs.pages.filter(updated);
  if (!ups.length) return '';
  const tip = ups.map(p => `${pageName(p.url)}：v${p.seen!.version} → v${p.latest}`).join('\n');
  return `<span class="si"> · <span class="upd" title="${esc(tip)}">${esc(T(`${ups.length} reference${ups.length === 1 ? '' : 's'} updated`, `${ups.length} 個參考有更新`))}</span></span>`;
}

function renderRail(): void {
  const d = shown();
  const issueViews = new Set((d?.issues ?? []).map(i => (i.placeholderFor ? 'api' : viewOf(i.target))));
  const ver = S.preview ? S.preview.version : (S.data?.version ?? 0);
  const foot = `<div class="rail-sep"></div><div class="rail-foot"><button class="verpill${UI.verFlip ? ' flip' : ''}" id="verPill" aria-haspopup="true"><b>v${ver}</b><span class="vsub">${esc(
    S.preview ? T('Previewing', '預覽中') : T('Versions', '版本紀錄'),
  )}</span><span class="muted">▾</span></button>${UI.verOpen ? verMenu() : ''}</div>`;
  $('#rail').innerHTML =
    VIEWS.filter(v => shownView(v.id)).map(
      v =>
        `<button class="vbtn${v.id === UI.view ? ' active' : ''}" data-view="${v.id}" title="${esc(viewName(v.id))} (${v.key})">${ICONS[v.id]}${
          issueViews.has(v.id) ? `<span class="ib" title="${esc(T('Inconsistent', '有不一致'))}"></span>` : ''
        }<span class="vname long">${esc(viewName(v.id))}</span><span class="vname short">${esc(v.short ?? viewName(v.id))}</span>${
          relCounts[v.id] ? `<span class="rb" title="${esc(T('Related elements', '相關元素'))}">${relCounts[v.id]}</span>` : `<kbd>${v.key}</kbd>`
        }</button>`,
    ).join('') + foot;
  UI.verFlip = false;
  placeTree();
}

/** Shows a node of the tree in the middle (null: design.md, as Document shows it). */
function showNode(id: string | null): void {
  if (UI.view !== 'prose' || (!id && UI.node)) switchView('prose');
  if (id === UI.node) return renderTree();
  UI.node = id;
  if (id && UI.commenting) setCommenting(false);
  hideHover();
  renderPane('prose');
  renderHead();
  renderTree();
  $('#panes').scrollTop = 0;
  requestAnimationFrame(renderOverlay);
}

function when(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  const today = new Date().toDateString() === t.toDateString();
  return `${today ? T('today', '今天') : `${t.getMonth() + 1}/${t.getDate()}`} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

function verMenu(): string {
  const d = S.data!;
  const cur = S.preview ? S.preview.version : d.version;
  const at = d.history.findIndex(h => h.v === d.version);
  return `<div class="popmenu" id="verMenu" role="menu">${d.history
    .map((h, i) => ({ ...h, undone: i > at }))
    .reverse()
    .map(
      x =>
        `<button class="vitem${x.v === cur ? ' cur' : ''}${x.undone ? ' undone' : ''}" data-ver="${x.v}" role="menuitem"><b>v${x.v}</b><span><div class="vt">${esc(noteText(x.note))}${
          x.v === d.version ? `<span class="vtag">${T('current', '目前')}</span>` : ''
        }${x.undone ? `<span class="vtag">${T('undone', '已撤銷')}</span>` : ''}${x.handoff ? `<span class="vtag">${T('handed off', '上次 handoff')}</span>` : ''}</div><div class="vw">${esc(when(x.at))}</div></span></button>`,
    )
    .join('')}</div>`;
}

function renderBanner(): void {
  const b = $('#previewBanner');
  const p = S.preview;
  if (!p) {
    b.hidden = true;
    return;
  }
  b.hidden = false;
  b.innerHTML = `<span>👁</span><span>${T(`Previewing <b>v${p.version}</b> · read-only`, `正在預覽 <b>v${p.version}</b> · 唯讀`)} — ${esc(noteText(p.note))}（${esc(when(p.at))}）</span><button class="btn" id="exitPreview">${esc(
    T(`Back to v${S.data?.version}`, `回到 v${S.data?.version}`),
  )}</button>`;
  $('#exitPreview').onclick = exitPreview;
}

async function previewVersion(v: number): Promise<void> {
  UI.verOpen = false;
  if (!S.data || v === S.data.version) return exitPreview();
  const h = S.data.history.find(x => x.v === v);
  try {
    const d = await api<DocView>('GET', `api/version/${v}`);
    setCommenting(false);
    S.preview = { ...d, note: h?.note ?? '', at: h?.at ?? '' };
    clearRel();
    renderAll();
  } catch (e) {
    toast(Tf('Could not open v{v}: {m}', '打不開 v{v}：{m}', { v, m: (e as Error).message }));
    renderRail();
  }
}

function exitPreview(): void {
  if (!S.preview) {
    renderRail();
    return;
  }
  S.preview = null;
  renderAll();
}

/* ---------- coach line, marks ---------- */

/** Which coach line shows: a referenced page's update (once), else the first-time one; none while commenting or previewing. */
function coachKind(): 'upstream' | 'first' | null {
  if (UI.commenting || S.preview) return null;
  if (store.get('sf-hint-upstream') !== 'off' && S.data?.refs.pages.some(updated)) return 'upstream';
  return UI.coachOff ? null : 'first';
}

function renderCoach(): void {
  const c = $('#coach');
  const kind = coachKind();
  c.hidden = !kind;
  if (!kind || c.dataset.on === kind) return;
  c.dataset.on = kind;
  if (kind === 'upstream') {
    c.innerHTML = `<span class="lead">${T('Referenced pages have new versions', '參考的頁面有新版本')}</span><span class="step">${T('Open References', '打開 References')}</span><span class="arr">→</span><span class="step">${T('Review changes', '檢視改動')}</span><span class="arr">→</span><span class="step">${T(
      'Decide them one by one in Discuss',
      '在討論裡一題一題決定',
    )}</span><span class="sp"></span><button class="btn sm" data-coach-off>${T('Got it', '知道了')}</button>`;
    return;
  }
  c.innerHTML = `<span><span class="lead">${T('First time?', '第一次用？')}</span> <span class="step"><span class="only-key">${T('Press <kbd>C</kbd>', '按 <kbd>C</kbd>')}</span><span class="only-touch">${T('Tap “✎ Comment”', '點「✎ 評論」')}</span></span> <span class="arr">→</span> <span class="step">${T(
    'click an element or drag over an area, write a line',
    '點一個元素或拖一塊區域，寫一句話',
  )}</span> <span class="arr">→</span> <span class="step"><span class="only-key">${T('press <kbd>⇧</kbd><kbd>A</kbd>', '按 <kbd>⇧</kbd><kbd>A</kbd>')}</span><span class="only-touch">${T('tap “Apply comments”', '點「套用評論」')}</span>${T(
    ' and the agent applies them',
    '讓 agent 套用',
  )}</span></span><button class="btn sm" data-coach-off title="${esc(T('Press ? to see it again', '之後按 ? 可以再看'))}">${T('Got it', '知道了')}</button>`;
}

function dismissCoach(): void {
  if (coachKind() === 'upstream') store.set('sf-hint-upstream', 'off');
  else {
    UI.coachOff = true;
    store.set('sf-hint', 'off');
  }
  renderCoach();
}

function renderMarks(): void {
  const d = S.data;
  $('#btnClearMarks').hidden = !!S.preview || !d || UI.marksCleared === d.version || !Object.values(d.diff).some(k => k !== 'del');
}

function clearMarks(): void {
  if (!S.data) return;
  UI.marksCleared = S.data.version;
  ghosts.forEach(g => {
    g.node?.remove();
    g.tag?.remove();
  });
  renderAll();
  toast(T('Marks cleared · the changes list still jumps to each one', '已清除標示 · 本輪改動仍可點選跳過去'));
}

/* ================= related (cross-view), selection, jump ================= */

let relCounts: Partial<Record<ViewId, number>> = {};
const relatedOf = (t: string) => (S.preview ? [] : ((S.live ?? S.data)?.related[t] ?? []));

function applyRel(eid?: string | null): void {
  const src = eid !== undefined ? eid : UI.pinned;
  const key = `${src ?? ''}|${UI.pinned ?? ''}|${!!S.preview}`;
  if (key === UI.relKey) return;
  UI.relKey = key;
  $$('.el.rel,.el.pinsrc').forEach(e => e.classList.remove('rel', 'pinsrc'));
  relCounts = {};
  const hint = $('#relHint');
  const hide = () => {
    hint.hidden = true;
    hint.dataset.html = '';
  };
  if (!src || S.preview) {
    hide();
    renderRailBadges();
    return;
  }
  if (UI.pinned) for (const v of VIEWS) findEl(panes[v.id], UI.pinned)?.classList.add('pinsrc');
  for (const r of relatedOf(src)) {
    for (const v of VIEWS) findEl(panes[v.id], r)?.classList.add('rel');
    const v = viewOf(r);
    if (v !== viewOf(src)) relCounts[v] = (relCounts[v] ?? 0) + 1;
  }
  renderRailBadges();
  if (!Object.keys(relCounts).length) return hide();
  const pinned = UI.pinned === src;
  const btns = VIEWS.filter(v => relCounts[v.id])
    .map(v => `<button class="rc" data-relview="${v.id}">${esc(viewName(v.id))} ${relCounts[v.id]}</button>`)
    .join('');
  const html = pinned
    ? `<span title="${esc(T('Pinned', '已釘選'))}">📌</span><span class="pl" title="${esc(fullLabel(src))}">${esc(REG.get(src)?.label ?? src)}</span><span class="muted">${T('Related', '相關')}</span>${btns}<button class="x" data-relclose title="${esc(
        T('Unpin (Esc)', '取消釘選（Esc）'),
      )}">✕ ${T('Unpin', '取消釘選')}</button>`
    : `<span class="muted">${T('Related', '相關')}</span>${btns}<span class="muted small">${T('click to pin', '點一下釘選')}</span>`;
  hint.classList.toggle('pinned', pinned);
  if (hint.hidden) {
    hint.hidden = false;
    hint.classList.remove('in');
    void hint.offsetWidth;
    hint.classList.add('in');
  }
  if (hint.dataset.html !== html) {
    hint.innerHTML = html;
    hint.dataset.html = html;
  }
}

let relT: ReturnType<typeof setTimeout> | undefined;
function scheduleRel(eid: string | null): void {
  if (UI.pinned || UI.commenting) return;
  clearTimeout(relT);
  if (eid && relatedOf(eid).length) relT = setTimeout(() => applyRel(eid), $('#relHint').hidden ? 120 : 40);
  else relT = setTimeout(() => applyRel(null), 280);
}

let railKey = '';
function renderRailBadges(): void {
  const k = JSON.stringify(relCounts);
  if (k !== railKey) {
    railKey = k;
    renderRail();
  }
}

function clearRel(): void {
  UI.pinned = null;
  clearTimeout(relT);
  applyRel(null);
}

function markSel(): void {
  $$('.selsrc').forEach(x => x.classList.remove('selsrc'));
  if (!UI.sel) return;
  for (const v of VIEWS) findEl(panes[v.id], UI.sel)?.classList.add('selsrc');
}

/** Lights up what the discussion points at (UI.lit), in every view. */
function renderLit(): void {
  $$('.el.lit').forEach(x => x.classList.remove('lit'));
  for (const t of UI.lit) for (const v of VIEWS) findEl(panes[v.id], t)?.classList.add('lit');
}

function pulse(el: Element): void {
  const pane = curPane();
  const r = relRect(el, innerOf(pane));
  const p = document.createElement('div');
  p.className = 'fx-pulse';
  Object.assign(p.style, { left: `${r.x - 6}px`, top: `${r.y - 6}px`, width: `${r.w + 12}px`, height: `${r.h + 12}px` });
  $('.overlay', pane).appendChild(p);
  setTimeout(() => p.remove(), 2300);
}

function jumpTo(t: string): void {
  const info = REG.get(t);
  if (!info) {
    toast(T('That element is not in this version', '這個元素在目前版本裡不存在'));
    return;
  }
  if (UI.view !== info.view) switchView(info.view);
  requestAnimationFrame(() => {
    const el = findEl(curPane(), t);
    if (!el) return;
    const op = el.closest<HTMLElement>('.op.collapsed');
    if (op) {
      UI.collapsed.delete(op.querySelector<HTMLElement>('[data-toggle]')?.dataset.toggle ?? '');
      op.classList.remove('collapsed');
    }
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    setTimeout(
      () => {
        pulse(el);
        renderOverlay();
      },
      reduced() ? 0 : 320,
    );
  });
}

/* ================= prose edited in place ================= */

function editProse(el: HTMLElement): void {
  if (UI.commenting || S.preview || UI.editingProse) return;
  if (S.round || S.chat) return toast(T('The agent is working; edit the text when the round ends', 'agent 正在處理，這一輪結束再改字'));
  const id = el.dataset.prose!;
  // The Markdown itself is edited, and shown again as it reads when nothing is saved.
  const node = S.data?.doc.nodes.find(n => !isBlock(n) && n.id === id);
  if (!node || isBlock(node)) return;
  const before = node.text;
  const shown = el.innerHTML;
  el.textContent = before;
  UI.editingProse = id;
  el.contentEditable = 'true';
  el.focus();
  let done = false;
  const finish = async (save: boolean) => {
    if (done) return;
    done = true;
    el.removeEventListener('keydown', onKey);
    const text = (el.innerText ?? '').replace(/\u00a0/g, ' ').trim();
    el.contentEditable = 'false';
    el.removeAttribute('contenteditable');
    UI.editingProse = null;
    if (!save || !text || text === before.trim()) {
      el.innerHTML = shown;
      if (pendingReload) void reload();
      return;
    }
    try {
      const r = await api<{ version: number }>('POST', `api/prose/${encodeURIComponent(id)}`, { text });
      toast(T(`Saved as v${r.version}`, `已存成 v${r.version}`));
    } catch (e) {
      el.innerHTML = shown;
      toast(Tf('Not saved: {m}', '沒有存起來：{m}', { m: (e as Error).message }));
    }
    await reload();
  };
  const onKey = (e: KeyboardEvent) => {
    if (isEnter(e) && !e.shiftKey) {
      e.preventDefault();
      void finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void finish(false);
    }
  };
  el.addEventListener('keydown', onKey);
  el.addEventListener('blur', () => void finish(true), { once: true });
}

/* ================= data ================= */

let pendingReload = false;
let loading: Promise<void> | null = null;

/** Reads the design again; `before` is what removed elements are cut from as ghosts (default: what the page had). */
async function reload(before?: DocView | null): Promise<void> {
  if (UI.editingProse) {
    pendingReload = true;
    return;
  }
  pendingReload = false;
  if (loading) {
    pendingReload = true;
    return loading;
  }
  loading = (async () => {
    try {
      const d = await api<DocView>('GET', 'api/doc');
      const prev = before ?? S.data;
      S.data = d;
      refreshRefs();
      // The server's word on the round wins: one that ended while the stream was down ends here too.
      if (d.apply) beginRound({ ...d.apply, lines: S.round?.lines.length ? S.round.lines : d.apply.lines });
      else if (S.round) endRound();
      const imp = d.import ?? reviewRound(d.review);
      if (imp) beginImport({ ...imp, lines: S.imp?.lines.length ? S.imp.lines : imp.lines });
      else if (S.imp) endImport();
      S.perms = d.permissions ?? [];
      if (d.chat) beginChat({ ...d.chat, lines: S.chat?.lines.length ? S.chat.lines : d.chat.lines });
      else if (S.chat) {
        endChat();
        void loadChat();
      }
      if (S.live) S.live = { ...d, doc: S.live.doc, issues: S.live.issues, diff: S.live.diff, related: S.live.related };
      if (prev && d.version !== prev.version) {
        UI.verFlip = true;
        if (Object.keys(d.diff).length) UI.animVersion = d.version;
        const removed = Object.entries(d.diff).filter(([, k]) => k === 'del').map(([t]) => t);
        if (!S.preview && removed.length) captureGhosts(removed, prev);
      }
      renderAll();
    } catch (e) {
      toast(Tf('Could not read the design: {m}', '讀不到設計稿：{m}', { m: (e as Error).message }));
    } finally {
      loading = null;
    }
  })();
  await loading;
  if (pendingReload) await reload();
}

function listen(): void {
  let es: EventSource | null = null;
  let t: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    es = new EventSource('api/events');
    es.addEventListener('doc', () => {
      clearTimeout(t);
      t = setTimeout(() => void reload(), 20);
    });
    const on = <D>(event: string, fn: (d: D) => void) =>
      es!.addEventListener(event, e => {
        counters.events++;
        try {
          fn(JSON.parse((e as MessageEvent<string>).data) as D);
        } catch (err) {
          console.warn(`specfit: bad ${event} event`, err);
        }
        sync();
      });
    on<{ ids: string[]; known: string[]; at: string }>('apply:start', d => {
      beginRound({ ids: d.ids, known: d.known, at: d.at, lines: S.round?.lines ?? [] });
      void loadChat();
    });
    on<{ line: string }>('apply:line', d => {
      if (!S.round) return;
      S.round.lines = [...S.round.lines, d.line].slice(-40);
      showLine(d.line);
      liveLine(d.line);
    });
    on<LivePreview>('apply:preview', showLive);
    on<Omit<ChatRound, 'lines'>>('chat:start', d => {
      beginChat({ ...d, lines: S.chat?.lines ?? [] });
      void loadChat();
    });
    on<{ line: string }>('chat:line', d => {
      if (!S.chat) return;
      S.chat.lines = [...S.chat.lines, d.line].slice(-40);
      liveLine(d.line);
    });
    on<LivePreview>('chat:preview', showLive);
    on<ChatInfo>('chat:queue', onChatInfo);
    on<Parameters<typeof onChatDone>[0]>('chat:done', d => {
      clearTimeout(t);
      onChatDone(d);
    });
    on<ApplyError>('chat:error', d => {
      clearTimeout(t);
      onChatError(d);
    });
    on<{ file: string; repo: string[]; at: string }>('import:start', d => beginImport({ file: d.file, repo: d.repo, at: d.at, lines: S.imp?.lines ?? [] }));
    on<{ line: string }>('import:line', d => {
      if (!S.imp) return;
      S.imp.lines = [...S.imp.lines, d.line].slice(-40);
      showLine(d.line);
    });
    on<LivePreview>('import:preview', showLive);
    on<ImportDone>('import:done', d => {
      clearTimeout(t);
      onImportDone(d);
    });
    on<ApplyError>('import:error', d => {
      clearTimeout(t);
      onImportError(d);
    });
    // A review of a reference's change: it runs as an import's agent stage does.
    on<{ url: string; at: string }>('review:start', d => beginImport(reviewRound({ url: d.url, at: d.at, lines: S.imp?.lines ?? [] })!));
    on<{ line: string }>('review:line', d => {
      if (!S.imp) return;
      S.imp.lines = [...S.imp.lines, d.line].slice(-40);
      showLine(d.line);
    });
    on<LivePreview>('review:preview', showLive);
    on<{ url: string; version: number | null; added: number }>('review:done', d => {
      clearTimeout(t);
      onReviewDone(d);
    });
    on<ApplyError>('review:error', d => {
      clearTimeout(t);
      endImport();
      showApplyMsg(Tf('The change was not reviewed; the reference stays updated, so you can review it again. {d}', '改動沒有檢視完；這個參考還是標著有更新，可以再檢視一次。{d}', { d: `<span class="detail">${esc(d.detail)}</span>` }));
      void reload();
    });
    on<DocView['refs']>('refs:changed', r => {
      if (!S.data) return;
      // A reference shown in the middle whose version moved is read again.
      const seenOf = () => (UI.node?.startsWith('ref:') ? JSON.stringify(S.data!.refs.pages.find(p => `ref:${p.url}` === UI.node) ?? null) : '');
      const was = seenOf();
      S.data.refs = r;
      refreshRefs();
      renderTree();
      // A new snapshot changes what the agent reads.
      void loadContext();
      renderTop();
      renderCoach();
      if (UI.view === 'prose' && was !== seenOf()) {
        renderPane('prose');
        renderHead();
      }
    });
    on<{ tree: Parameters<typeof setTree>[0] }>('files:changed', d => setTree(d.tree));
    // The agent or its model changed (the menu, or a specfit.json edited by hand): the head and the pill follow.
    es.addEventListener('config', () => void reload());
    on<Parameters<typeof onApplyDone>[0]>('apply:done', d => {
      clearTimeout(t);
      onApplyDone(d);
    });
    on<ApplyError>('apply:error', d => {
      clearTimeout(t);
      onApplyError(d);
    });
    on<Parameters<typeof onDiscuss>[0]>('discuss', onDiscuss);
    on<{ items: PermItem[] }>('permissions', d => onPerms(d.items));
    // A PRD design: the pieces came, the design is being written, or it was.
    on<DocView['prd']>('prd', p => {
      if (S.data) S.data.prd = p;
      renderSide();
      void reload();
    });
    on<{ version: number; pending: number }>('generate:done', d => {
      clearTimeout(t);
      UI.side = 'discuss';
      void reload().then(() => toast(Tf('v{v} · the design is written · {n} to confirm', 'v{v} · design 寫好了 · {n} 則待確認', { v: d.version, n: d.pending }), 'ok'));
    });
    on<ApplyError>('generate:error', d => {
      clearTimeout(t);
      void reload();
      toast(Tf('The design was not written: {m}', 'design 沒有寫成：{m}', { m: d.detail }));
    });
    // on connect and after a reconnect, catch up on whatever changed since the last read
    es.addEventListener('open', () => {
      if (S.data) void reload();
      void loadChat();
      void loadDiscuss();
    });
  };
  const drop = () => {
    es?.close();
    es = null;
  };
  // A browser allows six connections per address, for all designs together, so a hidden page gives its
  // own back. Not during a round (the design written from a PRD is one): only the stream says how an import
  // failed, or what was touched outside the design.
  const sync = () => {
    if (!document.hidden) {
      if (!es) connect();
    } else if (!(S.round || S.chat || S.imp || stream.held || S.data?.prd?.stage === 'generating' || (S.info.queue.items.length && !S.info.queue.held))) drop();
  };
  stream.sync = sync;
  sync();
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('beforeunload', drop);
}

/* ================= wiring ================= */

function toggleHelp(force?: boolean): void {
  const h = $('#help');
  h.hidden = force !== undefined ? !force : !h.hidden;
  $('#btnHelp').classList.toggle('on', !h.hidden);
}

/* ================= apply round ================= */

let tick: ReturnType<typeof setInterval> | undefined;
/** Seconds since the round started, in the strip. */
function tickRound(): void {
  clearInterval(tick);
  const t0 = Date.parse((S.round ?? S.imp)?.at ?? '') || Date.now();
  const put = () => {
    const el = document.getElementById('agentT');
    if (!(S.round ?? S.imp) || !el) return clearInterval(tick);
    el.textContent = `${Math.max(0, Math.round((Date.now() - t0) / 1000))} s`;
  };
  put();
  tick = setInterval(put, 1000);
}

function showLine(l: string, animate = true): void {
  const el = document.getElementById('agentLine');
  if (!el || el.textContent === l) return;
  el.textContent = l;
  el.title = l;
  if (!animate) return;
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
}

/** The edit pill and canvas outline while a round runs; it says so once the views show the agent's working copy. */
function renderPill(): void {
  const p = $('#editPill');
  const on = !!(S.round || S.chat || S.imp) && !S.preview;
  $('#stage').classList.toggle('editing', on);
  if (!on) {
    p.hidden = true;
    return;
  }
  p.hidden = false;
  const n = S.live ? Object.keys(S.live.diff).length : 0;
  const html = S.live
    ? `<span class="spin"></span><b>${T('Preview: the agent is editing', '預覽：agent 正在改')}</b><span class="sp2"></span><span class="f">${esc(T(`${n} change${n === 1 ? '' : 's'} so far · not saved yet`, `目前 ${n} 處改動 · 還沒存`))}</span>`
    : `<span class="spin"></span><b>${esc(Tf('{a} is editing', '{a} 正在修改', { a: curAgent().label }))}</b><span class="sp2"></span><span class="f">design.md</span>`;
  if (p.dataset.html !== html) {
    p.innerHTML = html;
    p.dataset.html = html;
  }
}

/** Why the last round failed, until the captain closes it or the next round starts. */
function showApplyMsg(html: string | null): void {
  const m = $('#applyMsg');
  m.hidden = !html;
  m.innerHTML = html ? `<span>${html}</span><button class="btn sm" data-msg-close>${T('Got it', '知道了')}</button>` : '';
}

/**
 * Repo files outside the design folder that changed during the round that just ended: the
 * agent's sandbox keeps it in its working folder, so it is said, not failed. Stays until closed
 * or the next round starts.
 */
function showRoundWarn(paths: string[] | undefined): void {
  const w = $('#roundWarn');
  w.hidden = !paths?.length;
  w.innerHTML = paths?.length
    ? `<span>${esc(Tf('Files outside {dir}/ changed during the round, by you or the agent: {files}', '{dir}/ 以外的檔案在這一輪裡有改動，可能是你，也可能是 agent：{files}', { dir: (S.data?.path ?? '').replace(/\/design\.md$/, ''), files: paths.join(', ') }))}</span><button class="btn sm" data-warn-close>${T('Got it', '知道了')}</button>`
    : '';
}

type ApplyError = RoundFailure;

function beginRound(r: Round): void {
  const fresh = !S.round;
  S.round = { ...r, lines: [...r.lines] };
  if (fresh) {
    showApplyMsg(null);
    showRoundWarn(undefined);
    closeExport();
  }
  renderTop();
  renderSide();
  renderModeBar();
  renderPill();
  requestAnimationFrame(renderOverlay);
}

/** The round ended: the preview goes, the committed version (whatever it is now) comes back. */
function endRound(): void {
  S.round = null;
  dropLive();
  clearInterval(tick);
  renderModeBar();
}

/** A chat message started: the pill, the outline and the working turn in the conversation. */
function beginChat(r: ChatRound): void {
  const fresh = !S.chat;
  S.chat = { ...r, lines: [...r.lines] };
  if (fresh) {
    showRoundWarn(undefined);
    closeExport();
  }
  renderTop();
  renderSide();
  renderPill();
  requestAnimationFrame(renderOverlay);
}

function endChat(): void {
  S.chat = null;
  dropLive();
}

let liveT: ReturnType<typeof setTimeout> | undefined;
let livePending: LivePreview | null = null;
/** The round ended: its working copy goes, also one not drawn yet, which the next round must not show. */
function dropLive(): void {
  S.live = null;
  livePending = null;
}
/** Draws the working copy, at most every 250 ms (the server already sends only settled copies). */
function showLive(p: LivePreview): void {
  livePending = p;
  if (liveT) return;
  liveT = setTimeout(() => {
    liveT = undefined;
    const lp = livePending;
    livePending = null;
    if (!lp || !(S.round || S.chat || S.imp) || !S.data) return;
    S.live = { ...S.data, ...lp };
    clearGhosts();
    // The side panel is built from S.data alone: redrawing it would only cost the captain a half-typed edit and the scroll.
    if (!S.preview) renderAll({ side: false });
    else renderPill();
  }, 250);
}

async function startApply(): Promise<void> {
  if (S.preview) return toast(T('Go back to the current version to apply', '預覽中不能套用，先回到目前版本'));
  if (S.round) return toast(T('This round is still running; new comments wait for the next one', '這一輪還在跑，新評論會排進下一輪'));
  if (S.chat) return toast(T('The agent is answering in the chat; apply when it is done', 'agent 正在回覆對話，等它結束再套用'));
  if (S.imp?.review) return toast(Tf('The agent is reviewing the change in {p}; apply when it is done', 'agent 正在檢視 {p} 的改動，等它結束再套用', { p: pageName(S.imp.review) }));
  if (S.imp) return toast(T('The agent is importing a document; apply when it is done', 'agent 正在匯入文件，等它結束再套用'));
  if (!openComments().length && points().length) {
    setSide('discuss');
    return toast(T('What is open waits for your decision: answer it here first', '剩下的都等你決定，先在這裡回答'));
  }
  if (!openComments().length) return toast(T('No comment to apply — press C and circle an element', '沒有待套用的評論 — 按 C 圈一個元素留言'));
  if (S.data?.config.unrestricted) toast(T('The agent command has no --restricted: it can reach past the design folder', 'agent 指令沒有 --restricted：它能碰到設計資料夾以外的檔案'));
  closePopover();
  const seen = counters.events;
  try {
    const r = await api<{ ids: string[]; known: string[] }>('POST', 'api/apply');
    // The stream usually says so first; a round that already ended (a missing CLI) must not come back.
    if (counters.events === seen && r.ids.length) beginRound({ ids: r.ids, known: r.known, at: new Date().toISOString(), lines: [] });
  } catch (e) {
    toast(Tf('Apply did not start: {m}', '套用沒有開始：{m}', { m: (e as Error).message }));
    await reload();
  }
}

function onApplyDone(r: { version: number; resolved: string[]; questions: unknown[]; diff: Record<string, string>; errors: string[]; outside?: string[] }): void {
  const before = S.data;
  endRound();
  showRoundWarn(r.outside);
  const n = Object.keys(r.diff).length;
  // In the chat, the round shows in the conversation, and a discussion goes on; elsewhere, the tab that shows what it did.
  if (UI.side !== 'chat' && UI.side !== 'discuss') UI.side = n ? 'changes' : r.questions.length ? 'discuss' : 'comments';
  void loadChat();
  void reload(before).then(() => {
    const k = r.resolved.length;
    if (n) toast(T(`v${r.version} · applied ${k} comment${k === 1 ? '' : 's'} · ${n} change${n === 1 ? '' : 's'}`, `v${r.version} · 套用 ${k} 則評論 · ${n} 處改動`), 'ok');
    else toast(T('The agent changed nothing and left you questions', 'agent 沒有改動，留了問題給你'));
    if (r.questions.length) setTimeout(() => toast(T(`The agent asks ${r.questions.length} question(s) — answer in Discuss`, `agent 有 ${r.questions.length} 個問題 — 到「討論」回答`)), 700);
    if (r.errors.length) setTimeout(() => toast(Tf('A block no longer parses: {e}', '有區塊解析不了：{e}', { e: r.errors[0]! })), 1400);
    const next = openComments().length;
    if (next) setTimeout(() => toast(T(`${next} comment(s) wait for the next round · press ⇧A`, `還有 ${next} 則評論等下一輪 · 按 ⇧A 套用`)), 2100);
    if (!UI.coachOff) dismissCoach();
  });
}

function onApplyError(e: ApplyError): void {
  endRound();
  showApplyMsg(failureHTML(e));
  void loadChat();
  void reload();
}

function onChatDone(d: { line: { version?: number | null; changes?: { kind: string }[] }; version: number | null; outside?: string[] }): void {
  const before = S.data;
  endChat();
  showRoundWarn(d.outside);
  void loadChat();
  void reload(before).then(() => {
    const n = d.line.changes?.length ?? 0;
    // In the Chat tab the reply says it.
    if (d.version && (UI.side !== 'chat' || UI.max)) toast(T(`v${d.version} · ${n} change${n === 1 ? '' : 's'}`, `v${d.version} · ${n} 處改動`), 'ok');
  });
}

function onChatError(e: ApplyError): void {
  endChat();
  chatFailed(e.reason);
  void loadChat();
  void reload();
  if (UI.side !== 'chat' && e.reason !== 'stopped') toast(T('The agent could not finish your message — see Chat', 'agent 沒有完成你的訊息 — 在「對話」'));
}

/* ================= import ================= */

interface ImportDone {
  version: number;
  pending: number;
  blocks: string[];
  errors: string[];
  outside?: string[];
}

/** What the captain pasted, as the clipboard gave it: HTML when it had some, kept while the text is as pasted. */
let pastedHtml: { html: string; text: string } | null = null;
/** The paste box's text, kept across redraws of the prose view. */
let importDraft = '';
/** The address box's text, kept the same way. */
let importAddr = '';

/** A design the page imports into: nothing structured in it yet, and no round running. */
const canImport = () => !!S.data?.importable && !S.preview && !S.imp && !S.round && !S.chat;

/** The import panel's last word (an error, "Converting…"), kept across redraws of the prose view. */
let importNote: { text: string; bad: boolean } | null = null;

function showImportNote(): void {
  const m = document.getElementById('importMsg');
  if (!m) return;
  m.textContent = importNote?.text ?? '';
  m.classList.toggle('bad', !!importNote?.bad);
}

function importMsg(text: string, bad = true): void {
  if (!document.getElementById('importMsg')) return toast(text);
  importNote = { text, bad };
  showImportNote();
}

/** The import's agent stage started (or the page learned of it): the strip, the pill, and the panel goes. */
function beginImport(r: ImportRound): void {
  const fresh = !S.imp;
  S.imp = { ...r, lines: [...r.lines] };
  if (fresh) {
    showApplyMsg(null);
    showRoundWarn(undefined);
    closeExport();
    renderAll();
    tickRound();
  } else renderTop();
}

function endImport(): void {
  S.imp = null;
  dropLive();
  clearInterval(tick);
}

async function sendImport(form: FormData, doing = T('Converting…', '轉換中…')): Promise<void> {
  if (!canImport()) return toast(T('The agent is busy; import when it is done', 'agent 正在忙，等它結束再匯入'));
  if (UI.importSending) return;
  form.set('kind', UI.importKind);
  sending(true);
  importMsg(doing, false);
  const seen = counters.events;
  try {
    // Held until the round is known here (beginImport), so a page hidden meanwhile still hears it.
    await holdingStream(async () => {
      const r = await fetch('api/import', { method: 'POST', body: form });
      const j = (await r.json().catch(() => ({}))) as { error?: string; source?: string; at?: string; prd?: boolean };
      if (!r.ok) throw new Error(j.error ?? String(r.status));
      importDraft = '';
      importAddr = '';
      importNote = null;
      pastedHtml = null;
      // A PRD runs no agent stage: the page asks for the captain's part next.
      if (j.prd) {
        UI.side = 'discuss';
        return void reload();
      }
      // The stream usually says so first.
      if (counters.events === seen) beginImport({ file: j.source ?? '', at: j.at ?? new Date().toISOString(), lines: [] });
      void reload();
    });
  } catch (e) {
    importMsg(Tf('Not imported: {m}', '沒有匯入：{m}', { m: (e as Error).message }));
  } finally {
    sending(false);
  }
}

/** Turns the import panel's controls off while an import is sent, and on again after. */
function sending(on: boolean): void {
  UI.importSending = on;
  for (const id of ['importGo', 'importAddrGo', 'importAddr', 'importPick', 'importAgain']) {
    const b = document.getElementById(id) as HTMLButtonElement | HTMLInputElement | null;
    if (b) b.disabled = on;
  }
}

function importFile(f: File): void {
  if (!canImport()) {
    return toast(
      S.data?.importable
        ? T('The agent is busy; import when it is done', 'agent 正在忙，等它結束再匯入')
        : Tf('This design already has diagrams; import into a new one with: specfit import <file> --name <name>{here}', '這份設計已經有圖了；要匯入新的，用：specfit import <檔案> --name <名稱>{here}', {
            here: S.data?.here ? ' --here' : '',
          }),
    );
  }
  if (UI.view !== 'prose') switchView('prose');
  if (/\.docx?$/i.test(f.name)) {
    return importMsg(T("Word files (.docx, .doc) aren't supported yet. Open the file, copy its text and paste it here.", 'Word 檔（.docx、.doc）還不支援。打開檔案、複製文字，貼在這裡。'));
  }
  if (!/\.(md|markdown|txt|html?)$/i.test(f.name)) return importMsg(T('Specfit imports .md and .html files; paste anything else as text.', 'Specfit 匯入 .md 和 .html 檔；其他格式請貼上文字。'));
  const form = new FormData();
  form.append('file', f, f.name);
  void sendImport(form);
}

function importPasted(): void {
  const text = importDraft;
  if (!text.trim()) return importMsg(T('Paste some text first, or choose a file.', '先貼上文字，或選一個檔案。'));
  const form = new FormData();
  const html = pastedHtml && pastedHtml.text === text ? pastedHtml.html : null;
  form.append('text', html ?? text);
  form.append('format', html ? 'html' : 'markdown');
  void sendImport(form);
}

/** A Confluence page by its address: the server reads it (in Chrome when it needs a login) and imports it as the file it becomes. */
function importAddress(): void {
  const address = importAddr.trim();
  if (!address) return importMsg(T('Paste the address of a Confluence page first.', '先貼上 Confluence 頁面的網址。'));
  const form = new FormData();
  form.append('address', address);
  void sendImport(form, T('Reading the page…', '讀取頁面中…'));
}

/** Runs the agent stage again on the document the import kept (S.data.importAgain). */
async function importAgain(): Promise<void> {
  if (!canImport()) return toast(T('The agent is busy; import when it is done', 'agent 正在忙，等它結束再匯入'));
  const btn = document.getElementById('importAgain') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  const seen = counters.events;
  try {
    const r = await fetch('api/import/again', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const j = (await r.json().catch(() => ({}))) as { error?: string; at?: string };
    if (!r.ok) throw new Error(j.error ?? String(r.status));
    showApplyMsg(null);
    if (counters.events === seen) beginImport({ file: S.data?.importAgain ?? '', at: j.at ?? new Date().toISOString(), lines: [] });
    void reload();
  } catch (e) {
    if (btn) btn.disabled = false;
    importMsg(Tf('Not imported: {m}', '沒有匯入：{m}', { m: (e as Error).message }));
  }
}

function onImportDone(d: ImportDone): void {
  const before = S.data;
  endImport();
  showRoundWarn(d.outside);
  void reload(before).then(() => {
    toast(Tf('v{v} · imported · {n} to confirm', 'v{v} · 匯入完成 · {n} 則待確認', { v: d.version, n: d.pending }), 'ok');
    if (d.pending) {
      UI.side = 'discuss';
      renderSide();
    }
    if (d.errors.length) setTimeout(() => toast(Tf('A block does not parse: {e}', '有區塊解析不了：{e}', { e: d.errors[0]! })), 700);
  });
}

function onImportError(e: ApplyError): void {
  endImport();
  showApplyMsg(failureHTML(e, 'import'));
  void reload();
}

/** A review round as the page holds it: in the import's place. */
function reviewRound(r: DocView['review']): ImportRound | null {
  return r ? { file: '', review: r.url, repo: [], at: r.at, lines: r.lines } : null;
}

/** The review ended: the points it added wait in Discuss. */
function onReviewDone(d: { version: number | null; added: number }): void {
  const before = S.data;
  endImport();
  void reload(before).then(() => {
    toast(
      d.version === null
        ? T('Reviewed: the change touches nothing in this design', '檢視完：這次改動沒有碰到這份 design')
        : Tf('v{v} · change reviewed · {n} to confirm', 'v{v} · 改動檢視完 · {n} 則待確認', { v: d.version, n: d.added }),
      'ok',
    );
    setSide('discuss');
  });
}

function wireImport(): void {
  const panesEl = $('#panes');
  panesEl.addEventListener('click', e => {
    const t = e.target as Element;
    const kind = t.closest<HTMLElement>('[data-ikind]');
    if (kind) {
      UI.importKind = kind.dataset.ikind === 'design' ? 'design' : 'prd';
      for (const b of document.querySelectorAll<HTMLElement>('[data-ikind]')) {
        b.classList.toggle('on', b === kind);
        b.setAttribute('aria-checked', String(b === kind));
      }
    } else if (t.closest('#importPick')) $<HTMLInputElement>('#importFile').click();
    else if (t.closest('#importGo')) importPasted();
    else if (t.closest('#importAddrGo')) importAddress();
    else if (t.closest('#importAgain')) void importAgain();
  });
  panesEl.addEventListener('change', e => {
    const input = e.target as HTMLInputElement;
    if (input.id !== 'importFile' || !input.files?.[0]) return;
    importFile(input.files[0]);
    input.value = '';
  });
  panesEl.addEventListener('input', e => {
    const ta = e.target as HTMLTextAreaElement;
    if (ta.id === 'importPaste') importDraft = ta.value;
    if (ta.id === 'importAddr') importAddr = ta.value;
  });
  panesEl.addEventListener('keydown', e => {
    if ((e.target as HTMLElement).id === 'importAddr' && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      importAddress();
    }
  });
  panesEl.addEventListener('paste', e => {
    const ta = e.target as HTMLTextAreaElement;
    if (ta.id !== 'importPaste') return;
    const html = e.clipboardData?.getData('text/html');
    const empty = !ta.value.trim();
    // After the browser puts the plain text in: that text, as pasted, stands for the HTML.
    setTimeout(() => {
      importDraft = ta.value;
      pastedHtml = html && empty ? { html, text: ta.value } : null;
    });
  });
  // A file dropped anywhere on the page: imported into an empty design, never opened by the browser.
  const files = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  document.addEventListener('dragover', e => {
    if (!files(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = canImport() ? 'copy' : 'none';
    document.body.classList.toggle('dropping', canImport());
  });
  document.addEventListener('dragleave', e => {
    if (!e.relatedTarget) document.body.classList.remove('dropping');
  });
  document.addEventListener('drop', e => {
    if (!files(e)) return;
    e.preventDefault();
    document.body.classList.remove('dropping');
    const f = e.dataTransfer!.files[0];
    if (f) importFile(f);
  });
}

function copyFrom(btn: HTMLElement): void {
  const j = btn.dataset.copyJson;
  if (j !== undefined) {
    const text = copyStore.json[Number(j)];
    if (text !== undefined) void copyText(text).then(ok => toast(ok ? T('JSON copied', '已複製 JSON') : T('The browser refused to copy', '瀏覽器不讓複製')));
    return;
  }
  const c = copyStore.curl[Number(btn.dataset.copyCurl)];
  if (!c?.text) return;
  void c.text.then(copyText).then(ok => toast(ok ? T('curl copied, signed', '已複製 curl（含簽章）') : T('The browser refused to copy', '瀏覽器不讓複製')));
}

function wire(): void {
  $('#btnComment').onclick = () => setCommenting(!UI.commenting);
  $('#btnApply').onclick = () => void startApply();
  $('#btnAgent').onclick = () => openChat();
  $('#btnExport').onclick = openExport;
  $('#btnRefs').onclick = () => S.data && openRefs(S.data);
  $('#btnClearMarks').onclick = clearMarks;
  $('#applyMsg').addEventListener('click', e => {
    if ((e.target as Element).closest('[data-msg-close]')) showApplyMsg(null);
  });
  $('#roundWarn').addEventListener('click', e => {
    if ((e.target as Element).closest('[data-warn-close]')) showRoundWarn(undefined);
  });
  $('#btnHelp').onclick = e => {
    e.stopPropagation();
    toggleHelp();
  };
  $('#btnTheme').onclick = toggleTheme;
  onTheme(drawDiagrams);
  wireLang();
  $('#coach').addEventListener('click', e => {
    if ((e.target as Element).closest('[data-coach-off]')) dismissCoach();
  });
  $('#modeBar').addEventListener('click', e => {
    if ((e.target as Element).closest('[data-mode-exit]')) setCommenting(false);
  });
  $('#status').addEventListener('click', e => {
    if (!(e.target as Element).closest('#statBtn') || !S.data) return;
    const i = realIssues(S.data)[0];
    if (i) jumpTo(i.target);
    else if (openComments().length) setSide('comments');
    else if (points().length) setSide('discuss');
    else toast(T('Nothing waiting', '沒有待處理的事'));
  });
  $('#btnMax').onclick = () => setMax(!UI.max);
  $('#zoom').addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-zoom]');
    if (!b) return;
    if (b.dataset.zoom === 'in') zoomBy(1.25);
    else if (b.dataset.zoom === 'out') zoomBy(0.8);
    else zoomFit();
  });
  $('#panes').addEventListener(
    'wheel',
    e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.01), { x: e.clientX, y: e.clientY });
    },
    { passive: false },
  );
  $('#rail').addEventListener('click', e => {
    const t = e.target as Element;
    // The tree under Document has its own clicks.
    if (e.composedPath().some(x => (x as Element).id === 'ftree')) return;
    const vb = t.closest<HTMLElement>('.vbtn');
    if (vb) return switchView(vb.dataset.view as ViewId);
    if (t.closest('#verPill')) {
      UI.verOpen = !UI.verOpen;
      return renderRail();
    }
    const vi = t.closest<HTMLElement>('.vitem');
    if (vi) void previewVersion(Number(vi.dataset.ver));
  });
  document.addEventListener('click', e => {
    const t = e.target as Element;
    if (UI.verOpen && !t.closest('.rail-foot')) {
      UI.verOpen = false;
      renderRail();
    }
    // A dot that was clicked may be drawn again by now; that click opened the popover.
    if (popOpen() && t.isConnected && !t.closest('#popover') && !t.closest('#panes')) commitOrClose();
    if (!$('#help').hidden && !t.closest('#help') && !t.closest('#btnHelp')) toggleHelp(false);
  });
  $('#relHint').addEventListener('click', e => {
    const t = e.target as Element;
    const b = t.closest<HTMLElement>('[data-relview]');
    if (b) {
      const v = b.dataset.relview as ViewId;
      const src = UI.pinned || (UI.relKey ?? '').split('|')[0];
      if (!src) return;
      UI.pinned = src;
      clearTimeout(relT);
      switchView(v);
      const first = relatedOf(src).find(r => viewOf(r) === v);
      if (first) jumpTo(first);
      UI.relKey = null;
      applyRel();
      return;
    }
    if (t.closest('[data-relclose]')) clearRel();
  });
  $('#relHint').addEventListener('pointerenter', () => clearTimeout(relT));
  $('#relHint').addEventListener('pointerleave', () => scheduleRel(null));

  const panesEl = $('#panes');
  panesEl.addEventListener('click', e => {
    const t = e.target as Element;
    const copy = t.closest<HTMLElement>('[data-copy-json],[data-copy-curl]');
    if (copy) {
      e.stopPropagation();
      return copyFrom(copy);
    }
    const dot = t.closest<HTMLElement>('.cdot');
    if (dot?.classList.contains('q')) {
      setSide('discuss');
      return showPoint(dot.dataset.cid!);
    }
    if (dot) {
      UI.focusComment = dot.dataset.cid ?? null;
      const back = UI.max;
      setSide('comments');
      focusCard(dot.dataset.cid!);
      const on = S.data?.doc.comments.find(c => c.id === dot.dataset.cid)?.target.map(x => findEl(curPane(), x)).find(Boolean);
      if (back) on?.scrollIntoView({ block: 'center' });
      editFromDot(dot);
      return;
    }
    if (UI.commenting) {
      if (t.closest('a[href]')) e.preventDefault(); // the click is a comment on the text
      return;
    }
    if (t.closest('a[href]')) return;
    const tg = t.closest<HTMLElement>('[data-toggle]');
    if (tg) {
      const id = tg.dataset.toggle!;
      if (UI.collapsed.has(id)) UI.collapsed.delete(id);
      else UI.collapsed.add(id);
      tg.parentElement!.classList.toggle('collapsed');
      renderOverlay();
    }
    // A reference in a flow stands for a step drawn elsewhere.
    const ref = t.closest<SVGElement>('[data-jump]');
    if (ref) return jumpTo(ref.dataset.jump!);
    const chip = t.closest<HTMLElement>('[data-goto]');
    if (chip) return switchView(chip.dataset.goto as ViewId);
    if (t.closest('[contenteditable="true"]')) return;
    const el = t.closest<HTMLElement>('[data-eid]');
    if (el && !S.preview) {
      UI.sel = el.dataset.eid!;
      markSel();
      renderCtx();
      if (UI.side === 'discuss') renderSide();
    }
    if (el && relatedOf(el.dataset.eid!).length) {
      clearTimeout(relT);
      UI.pinned = UI.pinned === el.dataset.eid ? null : el.dataset.eid!;
      applyRel(UI.pinned || el.dataset.eid);
    } else if (!el && UI.pinned) clearRel();
  });
  panesEl.addEventListener('dblclick', e => {
    const p = (e.target as Element).closest<HTMLElement>('[data-prose]');
    if (p) editProse(p);
  });

  document.addEventListener('keydown', e => {
    const target = e.target as Element;
    const typing = target.closest?.('input,textarea,[contenteditable="true"]');
    if (typing) {
      if (e.key === 'Escape' && !target.closest('[contenteditable="true"]')) {
        (target as HTMLElement).blur();
        closePopover();
      }
      return;
    }
    // In the whole window the views are hidden, and the selection with them: Esc leaves first.
    if (e.key === 'Escape' && UI.sel && !UI.max && !inWhole() && !UI.verOpen && !S.preview && !popOpen() && !UI.commenting && !UI.pinned && $('#help').hidden && !exportOpen()) {
      UI.sel = null;
      markSel();
      renderCtx();
      if (UI.side === 'discuss') renderSide();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === 'Escape') {
      if (!$('#help').hidden) return toggleHelp(false);
      if (exportOpen()) return closeExport();
      if (popOpen()) return closePopover();
      if (UI.verOpen) {
        UI.verOpen = false;
        return renderRail();
      }
      if (UI.commenting) return setCommenting(false);
      if (UI.modelOpen) {
        UI.modelOpen = false;
        return renderSide();
      }
      if (inWhole()) return setWhole(false);
      // What is selected or pinned stays so on the way back.
      if (UI.max) return setMax(false);
      if (S.preview) return exitPreview();
      if (UI.pinned) return clearRel();
      return;
    }
    if (k === '?') {
      toggleHelp();
      e.preventDefault();
      return;
    }
    if (exportOpen()) return;
    const v = VIEWS.find(x => x.key === k);
    if (v && shownView(v.id)) return switchView(v.id);
    if (k === 'c' || k === 'C') {
      setCommenting(!UI.commenting);
      e.preventDefault();
      return;
    }
    if (k === 'a') {
      openChat();
      e.preventDefault();
      return;
    }
    if (k === 'd' || k === 'D') {
      setSide('discuss');
      if (phoneLayout()) $('.side').scrollIntoView({ block: 'start' });
      e.preventDefault();
      return;
    }
    if (k === 'A') return void startApply();
    if (k === 'e' || k === 'E') {
      openExport();
      e.preventDefault();
      return;
    }
    if (k === 'z') return void undo();
    if (k === 'Z') return void redo();
    if (k === '+' || k === '=') return zoomBy(1.25);
    if (k === '-' || k === '_') return zoomBy(0.8);
    if (k === '0') return zoomFit();
    if (k === 'f' || k === 'F') return setMax(!UI.max);
  });

  window.addEventListener('hashchange', () => {
    const v = hashView();
    if (v && v !== UI.view) switchView(v, v !== viewFromHash() ? false : true);
  });
  // The status pill fits its items whenever its room changes: a resize, the header coming back after
  // Whole window (it was measured while hidden), fonts arriving late. The width it settled at is kept so
  // its own change does not set it off again.
  let statusW = -1;
  new ResizeObserver(() => {
    const w = $('#status').clientWidth;
    if (w === statusW || !w) return;
    fitStatus();
    statusW = $('#status').clientWidth;
  }).observe($('#status'));
  let rz: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => {
      fitSide();
      relayout();
      if (UI.max) showLit();
      placePopover();
    }, 80);
  });
}

/* ================= boot ================= */

async function boot(): Promise<void> {
  initTheme();
  const root = $('#app');
  let d: DocView;
  try {
    d = await api<DocView>('GET', 'api/doc');
  } catch (e) {
    root.innerHTML = `<div class="empty-view"><b>Specfit</b>${esc((e as Error).message)}</div>`;
    return;
  }
  pickLang(d.config.pageLang);
  S.data = d;
  root.innerHTML = skeleton(d);
  document.body.insertAdjacentHTML('beforeend', overlays());
  for (const v of VIEWS) panes[v.id] = $(`.pane[data-view="${v.id}"]`);
  Object.assign(hooks, { renderAll, renderTop, renderCoach, renderSide, renderOverlay, jumpTo, switchView, reload, setSide, clearRel, renderPill, markSel, renderLit, beginChat, setMax });
  renderMax();
  readZoom();
  UI.coachOff = store.get('sf-hint') === 'off';
  UI.view = hashView() ?? (d.importable || noDesignYet(d.prd) ? 'prose' : UI.view);
  if (noDesignYet(d.prd)) UI.side = 'discuss';
  wire();
  wireImport();
  initCommentMode(scheduleRel);
  initSide();
  initChat();
  initSideWidth(change => {
    const body = $('#sideBody');
    const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
    dropBoxes();
    holding(() => {
      change();
      relayout();
    });
    if (atEnd) body.scrollTop = body.scrollHeight;
    placePopover();
  });
  initDiscuss();
  initScopeCard(renderSide);
  initAppendix();
  initFileView();
  initTree({
    show: showNode,
    // After the click that asked for it, which would close the menu again.
    versions: () =>
      setTimeout(() => {
        UI.verOpen = true;
        renderRail();
      }),
    exportAll: openExport,
    filesChanged: () => {
      forgetFiles();
      if (UI.node?.startsWith('file:')) {
        renderPane('prose');
        renderHead();
      }
    },
  });
  void loadTree();
  enableTableDrag(() => {
    renderPane('er');
    applyZoom('er');
  });
  if (d.apply) S.round = { ...d.apply };
  if (d.chat) S.chat = { ...d.chat };
  S.perms = d.permissions ?? [];
  initPerms(() => {
    if (UI.side === 'chat' || UI.side === 'discuss') renderSide();
  });
  const imp = d.import ?? reviewRound(d.review);
  if (imp) S.imp = { ...imp };
  await loadChat();
  // A hash that named a view this design does not show is put right.
  switchView(UI.view, !viewFromHash() || viewFromHash() === UI.view);
  renderAll();
  if (S.round || S.imp) tickRound();
  listen();
  // When the page opens, and every 30 minutes while it is open, the followed pages and issues are checked in the background.
  const checkFollowed = () => {
    const now = S.data;
    if (now?.refs.pages.some(p => (p.kind === 'page' || p.kind === 'issue') && p.follow) && !now.refs.checking) void api('POST', 'api/refs/check', {}).catch(() => {});
  };
  checkFollowed();
  setInterval(checkFollowed, CHECK_EVERY_MS);
  if (d.config.configError) toast(Tf('specfit.json: {m}', 'specfit.json 有問題：{m}', { m: d.config.configError }));
  if (d.config.unrestricted) {
    const w = $('#agentWarn');
    w.hidden = false;
    w.innerHTML = `<span>${Tf(
      'The agent command in {file} has no <code>--restricted</code>, so the agent can read and edit past the design folder. Add it, or remove agent.command to use the default.',
      '{file} 的 agent 指令沒有 <code>--restricted</code>，agent 能讀寫設計資料夾以外的檔案。加上它，或拿掉 agent.command 用預設的指令。',
      { file: esc(d.config.sharedFile) },
    )}</span>`;
  }
}

void boot();
