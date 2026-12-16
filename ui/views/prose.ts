// Prose: design.md as a document, with each diagram block as a chip that jumps to
// its view. Ported from the prototype's renderProse. A heading or paragraph can be
// edited in place (double-click); main.ts wires that to POST /api/prose/:id.

import { isBlock, type Block, type SeqItem } from '../../src/model.ts';
import { T } from '../i18n.ts';
import { attrs, reg, viewName, viewOf, type RC } from '../state.ts';
import { esc, trunc } from '../util.ts';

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
  }
}

export function renderProse(rc: RC): string {
  const doc = rc.data.doc;
  let s = `<article class="doc"><div class="doc-kicker mono">${esc(rc.data.path)} · v${rc.version}</div><h1>${esc(doc.title)}</h1>`;
  for (const n of doc.nodes) {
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
      reg(t, 'prose', `${'#'.repeat(n.depth ?? 2)} ${n.text}`);
      const tag = (n.depth ?? 2) <= 2 ? 'h3' : 'h4';
      s += `<${tag} ${attrs(rc, t, 'ph')} data-prose="${esc(n.id)}">${esc(n.text)}</${tag}>`;
    } else {
      reg(t, 'prose', `「${trunc(n.text, 14)}」`);
      s += `<p ${attrs(rc, t, 'pp')} data-prose="${esc(n.id)}">${esc(n.text)}</p>`;
    }
  }
  return `${s}</article>`;
}
