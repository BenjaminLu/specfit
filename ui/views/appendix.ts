// The appendix under the Document: every question decided in Discuss, with the options that were
// weighed and what was said about it. It is evidence beside the spec, never part of design.md.

import type { DecisionRecord } from '../../src/discuss/log.ts';
import { T, Tf } from '../i18n.ts';
import { replyHTML } from '../reply.ts';
import { api, REG, S } from '../state.ts';
import { $, esc } from '../util.ts';

let records: DecisionRecord[] = [];
const opened = new Set<string>();

function recordHTML(d: DecisionRecord, i: number): string {
  const key = `${i}/${d.title}`;
  return `<details class="ev" data-ev="${esc(key)}"${opened.has(key) ? ' open' : ''}><summary><b>${esc(d.title)}</b>${
    d.confirmed ? '' : `<span class="pill">${T('Not a comment yet', '還不是評論')}</span>`
  }<small>${esc(Tf('Decided: {a}', '決定：{a}', { a: d.answer }))}</small></summary>
  <p><b>${esc(d.question)}</b></p><p>${esc(d.why)}</p>
  <div class="ev-t"><table><thead><tr><th>${T('Option', '選項')}</th><th>${T('Gives', '好處')}</th><th>${T('Costs', '代價')}</th></tr></thead><tbody>${d.options
    .map((o, k) => `<tr${k === d.chosen ? ' class="on"' : ''}><td>${k === d.chosen ? '✓ ' : ''}${esc(o.label)}</td><td${o.cost ? '' : ' colspan="2"'}>${esc(o.consequence)}</td>${o.cost ? `<td>${esc(o.cost)}</td>` : ''}</tr>`)
    .join('')}${d.chosen === null ? `<tr class="on"><td>✓ ${esc(d.answer)}</td><td colspan="2">${T('Your own answer', '你自己寫的答案')}</td></tr>` : ''}</tbody></table></div>${
    d.talk.length ? `<p class="muted">${T('What was said', '討論時的依據')}</p>${d.talk.map(x => `<blockquote>${x.role === 'captain' ? `<b>${esc(x.text)}</b>` : `<div class="reply">${replyHTML(x.text, [...REG.keys()])}</div>`}</blockquote>`).join('')}` : ''
  }</details>`;
}

export const appendixHTML = () =>
  records.length
    ? `<h3>${T('Appendix: decisions and trade-offs', '附錄：決定與取捨')}</h3><p class="muted">${T(
        'The spec says what holds. This is what was weighed on the way, and goes along in the handoff.',
        '正文只寫結論。這裡留下當時考慮過什麼、為什麼這樣選，匯出派工單時一起附上。',
      )}</p>${records.map(recordHTML).join('')}`
    : '';

/** Reads the decisions again and draws them where the Document is; nothing else there is touched. */
export async function loadAppendix(): Promise<void> {
  try {
    const next = await api<DecisionRecord[]>('GET', 'api/decisions');
    if (JSON.stringify(next) === JSON.stringify(records)) return;
    records = next;
  } catch {
    return; // the discussion itself says when the server is away
  }
  const box = document.getElementById('appendix');
  if (box && !S.preview) box.innerHTML = appendixHTML();
}

export function initAppendix(): void {
  // `toggle` does not bubble.
  $('#panes').addEventListener('toggle', e => {
    const d = e.target as HTMLDetailsElement;
    if (d.dataset?.ev) opened[d.open ? 'add' : 'delete'](d.dataset.ev);
  }, true);
}
