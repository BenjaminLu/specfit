// Prose: design.md as a document, with each diagram block as a chip that jumps to
// its view. Ported from the prototype's renderProse. A heading or paragraph can be
// edited in place (double-click); main.ts wires that to POST api/prose/:id.

import { isBlock, plainTitle, type Block, type SeqItem } from '../../src/model.ts';
import { T, Tf } from '../i18n.ts';
import { blockHTML, codeHTML, inlineHTML, plainText } from '../markdown.ts';
import { appendixHTML } from './appendix.ts';
import { attrs, reg, S, UI, viewName, viewOf, type RC } from '../state.ts';
import { esc, trunc } from '../util.ts';
import { REFS_END, REFS_START } from '../../src/refs-markers.ts';
import { prdPlaceholder, prdSourceHTML } from '../scope-card.ts';

function count(items: SeqItem[]): number {
  return items.reduce((n, it) => n + (it.type === 'alt' ? it.branches.reduce((m, b) => m + count(b.items), 0) : 1), 0);
}

function summary(b: Block): string {
  if (b.error) return T(`does not parse (line ${b.error.line})`, `解析失敗（line ${b.error.line}）`);
  switch (b.kind) {
    case 'flow':
      return T(`${b.nodes.length} steps`, `${b.nodes.length} 個步驟`);
    case 'sequence':
      return T(`${count(b.items)} messages`, `${count(b.items)} 則訊息`);
    case 'erd':
      return T(`${b.tables.length} tables`, `${b.tables.length} 張表`);
    case 'openapi':
      return T(`${b.ops.length} operations`, `${b.ops.length} 個 operation`);
    case 'redis':
      return T(`${b.keys.length} keys`, `${b.keys.length} 個 key`);
  }
}

/** The row that runs the agent stage again on the document an import kept, when it has not drawn it. */
function again(source: string | null): string {
  if (!source) return '';
  const file = source.replace(/^source\//, '');
  return `<div class="iz-row iz-again"><span class="iz-msg">${esc(Tf('{f} is in, but not drawn yet.', '{f} 已經放進來，但還沒畫成圖。', { f: file }))}</span><button class="btn" id="importAgain">${esc(T('Run the import again', '重新匯入'))}</button></div>`;
}

/**
 * The import panel of a design with nothing structured in it yet: drop or choose a
 * .md / .html file, give a Confluence page's address, or paste the text. main.ts wires it
 * to POST api/import, and its Run the import again to POST api/import/again.
 */
function importPanel(): string {
  return `<section class="import-zone" id="importZone" aria-label="${esc(T('Import a document', '匯入文件'))}">
  <b>${esc(T('Start from a document you already have', '從手上的文件開始'))}</b>
  <p>${esc(T(
    'Drop a .md or .html file here (a Confluence export works), or paste its text. The text goes in as it is; the agent then draws the flow, sequence, ER and API, and leaves 待確認 where the document does not say.',
    '把 .md 或 .html 檔拖進來（Confluence 匯出的也可以），或貼上文字。原文照原樣放進來；接著 agent 畫出流程、Sequence、ER 和 API，文件沒說清楚的地方留下「待確認」。',
  ))}</p>
  <div class="hm-seg iz-kind" id="importKind" role="radiogroup">
    <button type="button" role="radio" data-ikind="prd" aria-checked="${UI.importKind === 'prd'}"${UI.importKind === 'prd' ? ' class="on"' : ''}><b>PRD</b><span>${esc(T('Requirements, with nothing built yet. Pick your part first, then the design is written', '需求，還沒有實作。先選你負責的範圍，再產生 design'))}</span></button>
    <button type="button" role="radio" data-ikind="design" aria-checked="${UI.importKind === 'design'}"${UI.importKind === 'design' ? ' class="on"' : ''}><b>Design spec</b><span>${esc(T('A design that says how it is built: import it and go on from there', '已經有實作設計，直接匯入接著改'))}</span></button>
  </div>
  ${again(S.data?.importAgain ?? null)}<div class="iz-row"><button class="btn" id="importPick">${esc(T('Choose a file…', '選擇檔案…'))}</button><span class="iz-types mono">.md · .html</span><input type="file" id="importFile" accept=".md,.markdown,.txt,.html,.htm" hidden></div>
  <div class="iz-row iz-addr"><input type="url" id="importAddr"${UI.importSending ? ' disabled' : ''} autocomplete="off" spellcheck="false" aria-label="${esc(T('Address of a Confluence page', 'Confluence 頁面的網址'))}" placeholder="${esc(T('…or paste the address of a Confluence page', '…或貼上 Confluence 頁面的網址'))}"><button class="btn" id="importAddrGo"${UI.importSending ? ' disabled' : ''}>${esc(T('Read the page', '讀取頁面'))}</button></div>
  <textarea id="importPaste" rows="5" aria-label="${esc(T('Paste the text', '貼上文字'))}" placeholder="${esc(T('…or paste the text here', '…或把文字貼在這裡'))}"></textarea>
  <div class="iz-row"><span class="iz-msg" id="importMsg" role="status"></span><button class="btn primary" id="importGo"${UI.importSending ? ' disabled' : ''}>${esc(T('Import', '匯入'))}</button></div>
</section>`;
}

export function renderProse(rc: RC): string {
  const doc = rc.data.doc;
  let s = `<article class="doc"><div class="doc-kicker mono">${esc(rc.data.path)} · v${rc.version}</div><h1>${inlineHTML(doc.title)}</h1>`;
  if (rc.data.importable && !rc.preview && !S.imp) s += importPanel();
  const waiting = prdPlaceholder();
  if (waiting && !rc.preview) s += `<p class="prd-wait">${esc(waiting)}</p>${prdSourceHTML(doc.title)}`;
  let afterBlock = false;
  /** Inside design.md's References section (src/refs.ts): drawn as a box, nothing in it to comment on. */
  let inRefs = false;
  for (const part of doc.parts) {
    if (part.type === 'text') {
      s += codeHTML(part.text, afterBlock);
      afterBlock = false;
      if (part.text.includes(REFS_START)) {
        s += '<section class="refs-box">';
        inRefs = true;
      }
      if (inRefs && part.text.includes(REFS_END)) {
        s += '</section>';
        inRefs = false;
      }
    }
    if (part.type !== 'node') continue;
    const n = part.node;
    if (inRefs && !isBlock(n)) {
      s += n.type === 'h' ? `<h3>${inlineHTML(n.text)}</h3>` : blockHTML(n.text);
      continue;
    }
    afterBlock = isBlock(n);
    if (isBlock(n)) {
      const t = `${n.kind}:${n.id}`;
      const view = viewOf(t);
      reg(t, 'prose', `${n.kind} id=${n.id}`);
      const bad = rc.issueList.filter(i => !i.placeholderFor && i.target.startsWith(`${t}#`)).length;
      s += `<div ${attrs(rc, t, 'chip')} data-goto="${view}"><span class="mono">\`\`\`${esc(n.kind)} id=${esc(n.id)}</span><span class="muted">${esc(summary(n))}</span>${
        bad ? `<span class="cbad">${esc(T(`${bad} inconsistent`, `${bad} 處不一致`))}</span>` : ''
      }<span class="goto">${esc(T(`Open in ${viewName(view)} →`, `在 ${viewName(view)} 檢視 →`))}</span></div>`;
      continue;
    }
    if (!n.id) continue;
    const t = `prose:doc#${n.id}`;
    if (n.type === 'h') {
      reg(t, 'prose', `${'#'.repeat(n.depth ?? 2)} ${plainTitle(n.text)}`);
      const tag = (n.depth ?? 2) <= 2 ? 'h3' : 'h4';
      s += `<${tag} ${attrs(rc, t, 'ph')} data-prose="${esc(n.id)}">${inlineHTML(n.text)}</${tag}>`;
    } else {
      reg(t, 'prose', `「${trunc(plainText(n.text).trim(), 14)}」`);
      s += `<div ${attrs(rc, t, 'pp')} data-prose="${esc(n.id)}">${blockHTML(n.text)}</div>`;
    }
  }
  if (inRefs) s += '</section>';
  return `${s}${rc.preview ? '' : `<section class="appendix" id="appendix">${appendixHTML()}</section>`}</article>`;
}
