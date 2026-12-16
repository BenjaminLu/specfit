// Shared by the views: one section per block of a kind, the last good render of a
// block that no longer parses (with its error line), and the empty view.

import { isBlock, type Block } from '../../src/model.ts';
import { T } from '../i18n.ts';
import { type RC, type ViewId, viewName } from '../state.ts';
import { esc } from '../util.ts';

/** `kind:id` → the block as it last parsed; a broken block renders this instead. */
const lastGood = new Map<string, Block>();

export function emptyView(rc: RC, view: ViewId, kind: string): string {
  return `<div class="empty-view"><b>${esc(T(`v${rc.version} has no ${viewName(view)} block yet`, `v${rc.version} 還沒有 ${viewName(view)} 區塊`))}</b>${esc(
    T(`Add a \`\`\`${kind} id=… block to design.md and it shows here.`, `在 design.md 加一個 \`\`\`${kind} id=… 區塊，這裡就會畫出來。`),
  )}</div>`;
}

export function renderBlocks<B extends Block>(rc: RC, view: ViewId, kind: B['kind'], one: (rc: RC, b: B) => string): string {
  const blocks = rc.data.doc.nodes.filter(isBlock).filter((b): b is B => b.kind === kind);
  if (!blocks.length) return emptyView(rc, view, kind);
  return blocks
    .map(b => {
      const key = `${kind}:${b.id}`;
      let body: string;
      let err = '';
      if (b.error) {
        err = `<div class="block-error" role="status"><b>${esc(kind)} id=${esc(b.id)}</b><span>line ${b.error.line}: ${esc(b.error.message)}</span></div>`;
        const good = lastGood.get(key) as B | undefined;
        body = good
          ? `<div class="stale" title="${esc(T('The last version that parsed', '上一次解析成功的版本'))}">${one(rc, good)}</div>`
          : `<div class="empty-view">${esc(T('Fix the line above and this view draws again.', '改好上面那一行，這個視圖就會重畫。'))}</div>`;
      } else {
        if (!rc.preview) lastGood.set(key, b);
        body = one(rc, b);
      }
      const head = blocks.length > 1 ? `<div class="blk-h">${esc(kind)} id=${esc(b.id)}</div>` : '';
      return `<section class="blk-sec" data-block="${esc(key)}">${head}${err}${body}</section>`;
    })
    .join('');
}
