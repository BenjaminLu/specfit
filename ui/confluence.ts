// The design as one page to paste into Confluence's editor: the text as it stands, the API
// and each ER table as tables, and a marked place for each diagram. A diagram is its own
// piece of HTML, an SVG with its look written in, for an HTML macro: Confluence drops the
// pictures in a pasted page, but a macro's HTML is kept as it is. A PNG of each is there too.
// Made in the browser, because only a browser can draw them; it is copied, never sent, so no
// login or token is involved.

import { isBlock, type ApiBlock, type Block, type DesignDoc, type ErdBlock, type JsonSchema, type RedisBlock } from '../src/model.ts';
import { sampleJson } from '../src/sample.ts';
import { exportSource, FOOTER } from '../src/source-macro.ts';
import { getLang, T } from './i18n.ts';
import { blockHTML, codeHTML, inlineHTML } from './markdown.ts';
import { mermaidPicture } from './mermaid.ts';
import { type DocView, type RC, viewName, viewOf } from './state.ts';
import { esc } from './util.ts';
import { renderErBlock } from './views/er.ts';
import { renderFlowBlock } from './views/flow.ts';
import { renderSeqBlock } from './views/seq.ts';

export interface Picture {
  /** As the page marks its place: "Picture 2 · Flow · user-flow". */
  name: string;
  blob: Blob;
  /** The diagram as HTML for an HTML macro: one SVG, nothing outside it. */
  code: string;
  /** The height to give the macro, in px: a macro's frame does not grow with what it holds. */
  height: number;
}
/** The design's source as an HTML macro: design.md folded, listed after the diagrams. */
export interface Source {
  name: string;
  code: string;
  height: number;
}
export interface ConfluencePage {
  html: string;
  pictures: Picture[];
  source: Source;
}

/** Room for a folded `<details>`: one line and the macro's frame. */
const SOURCE_HEIGHT = 64;

/** What of a drawing's look comes from the stylesheet, which a picture does not have. */
const STYLES = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'paint-order', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'display'];
const SANS = '-apple-system, "PingFang TC", "Microsoft JhengHei", "Segoe UI", sans-serif';
const MONO = 'ui-monospace, Menlo, Consolas, monospace';
/** The widest a picture is shown on a page. */
const SHOWN = 760;
/** Twice the width it is shown at, for sharp text, and no more: a paste of a large page of pictures is cut off. */
const scaleFor = (w: number, h: number) => Math.min((2 * Math.min(w, SHOWN)) / w, 8000 / h, Math.sqrt(24e6 / (w * h)));

interface Shot {
  blob: Blob;
  /** As wide as the diagram is on the screen, up to the width of a page. */
  width: number;
  code: string;
  height: number;
}

/** A style that says what is so anyway, left out so a diagram's HTML stays small. */
const DEFAULTS = new Set(['fill-opacity:1', 'stroke-dasharray:none', 'stroke-linecap:butt', 'stroke-linejoin:miter', 'paint-order:normal', 'letter-spacing:normal', 'text-transform:none', 'display:inline', 'stroke:none', 'stroke-width:1px', 'font-weight:400']);

/** The room a macro's frame takes round what it holds: its page's margin, and a little more. */
const FRAME = 32;

/** `svg` as HTML of its own, at most as wide as it is shown in a page, so the height it needs is known; in a narrower frame it shrinks to fit. */
function svgCode(svg: SVGSVGElement, w: number, h: number, own: boolean): { code: string; height: number } {
  const c = svg.cloneNode(true) as SVGSVGElement;
  const width = Math.round(Math.min(w, SHOWN));
  const height = Math.round((h * width) / w);
  c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  c.setAttribute('viewBox', `0 0 ${w} ${h}`);
  c.setAttribute('width', String(width));
  c.setAttribute('height', String(height));
  c.setAttribute('style', `display:block;width:100%;max-width:${width}px;height:auto;background:#fff`);
  // Specfit's own: the look is written into each element, so its classes and data say nothing.
  if (own) for (const e of [c, ...c.querySelectorAll('*')]) for (const a of [...e.attributes]) if (a.name === 'class' || a.name.startsWith('data-') || a.name === 'tabindex' || a.name === 'role') e.removeAttribute(a.name);
  return { code: `<div style="overflow:hidden">${new XMLSerializer().serializeToString(c)}</div>`, height: height + FRAME };
}

async function png(svg: SVGSVGElement, w: number, h: number, own = false): Promise<Shot> {
  const { code, height } = svgCode(svg, w, h, own);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  await img.decode();
  const k = scaleFor(w, h);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob(b => (b ? ok({ blob: b, width: Math.round(Math.min(w, SHOWN)), code, height }) : no(new Error('the picture is too large'))), 'image/png'));
}

/** Writes each element's look, as the frame's stylesheets give it, into its style attribute; drops the stylesheets. */
function inline(svg: SVGSVGElement, win: Window): void {
  for (const e of svg.querySelectorAll<SVGElement>('*')) {
    if (e.localName === 'style') continue;
    const c = win.getComputedStyle(e);
    let css = STYLES.map(p => `${p}:${c.getPropertyValue(p)}`).filter(d => !DEFAULTS.has(d)).join(';');
    if (e.localName === 'text' || e.localName === 'tspan') css += `;font-family:${c.fontFamily.toLowerCase().includes('mono') ? MONO : SANS}`;
    e.setAttribute('style', css);
  }
  for (const st of svg.querySelectorAll('style')) st.remove();
}

/**
 * Draws Specfit's own diagrams in the light theme, whatever the page is in: a frame with the same styles.
 * `draw` takes a view's HTML; `drawSvg`, an SVG drawn elsewhere (Mermaid), with its own stylesheet.
 */
async function studio<R>(use: (draw: (html: string) => Promise<Shot | null>, drawSvg: (svg: SVGSVGElement, w: number, h: number) => Promise<Shot>) => Promise<R>): Promise<R> {
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.style.cssText = 'position:fixed;left:-9999px;top:0;width:1200px;height:800px;border:0;visibility:hidden';
  document.body.append(f);
  try {
    const doc = f.contentDocument!;
    doc.documentElement.dataset.theme = 'light';
    for (const s of document.querySelectorAll('style')) doc.head.append(doc.importNode(s, true));
    const defs = document.querySelector('#ah-n')!.closest('defs')!;
    return await use(
      async html => {
        doc.body.innerHTML = html;
        const svg = doc.querySelector<SVGSVGElement>('svg.diagram');
        if (!svg) return null;
        svg.prepend(doc.importNode(defs, true));
        inline(svg, f.contentWindow!);
        return png(svg, Number(svg.dataset.w), Number(svg.dataset.h), true);
      },
      async (drawn, w, h) => {
        doc.body.innerHTML = '';
        const svg = doc.importNode(drawn, true);
        doc.body.append(svg);
        inline(svg, f.contentWindow!);
        return png(svg, w, h, true);
      },
    );
  } finally {
    f.remove();
  }
}

const CELL = 'border:1px solid #c1c7d0;padding:6px 8px;text-align:left;vertical-align:top';
const table = (head: string[], rows: string[][]) =>
  `<table style="border-collapse:collapse"><tbody><tr>${head.map(h => `<th style="${CELL};background:#f4f5f7">${esc(h)}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td style="${CELL}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

function apiHTML(b: ApiBlock, doc: DesignDoc): string {
  const json = (schema: JsonSchema | undefined, example?: unknown) => (schema ? `<pre><code>${esc(JSON.stringify(sampleJson(schema, doc, example).value, null, 2))}</code></pre>` : '');
  const code = (s: string) => `<code>${esc(s)}</code>`;
  return b.ops
    .map(o => {
      let s = `<h4>${code(`${o.method} ${o.path}`)}</h4>${o.summary ? `<p>${esc(o.summary)}</p>` : ''}`;
      const asked = [
        ...o.params.map(p => [code(p.name), esc(p.in), esc(p.type), p.required ? '✓' : '', esc(p.description ?? '')]),
        ...(o.body ?? []).map(f => [code(f.name), 'body', esc(f.type), ((o.bodySchema?.required as string[] | undefined) ?? []).includes(f.name) ? '✓' : '', '']),
      ];
      if (asked.length) s += table([T('Request', '請求'), T('In', '位置'), T('Type', '型別'), T('Required', '必填'), T('Description', '說明')], asked);
      s += json(o.bodySchema);
      if (o.responses.length) s += table([T('Response', '回應'), T('Description', '說明')], o.responses.map(r => [code(String(r.code)), esc(r.desc) + json(r.schema, r.example)]));
      return s;
    })
    .join('');
}

/** Each table's fields as a table, under the picture: what a picture of a wide diagram is too small to show. */
function erHTML(b: ErdBlock): string {
  const code = (s: string) => `<code>${esc(s)}</code>`;
  return b.tables
    .map(t => {
      const rows = t.fields.map(f => [
        code(f.name),
        code(f.type) + (f.enumValues?.length ? `<br>${f.enumValues.map(code).join(' ')}` : ''),
        [f.pk ? 'PK' : '', f.fk ? `FK → ${code(f.fk)}` : ''].filter(Boolean).join('<br>'),
        f.default !== undefined ? code(f.default) : '',
      ]);
      return `<h4>${code(t.id)}</h4>${table([T('Field', '欄位'), T('Type', '型別'), T('Key', '鍵'), T('Default', '預設值')], rows)}`;
    })
    .join('');
}

/** Each Redis key as a table of its fields, with who writes and reads it under it. */
function redisHTML(b: RedisBlock): string {
  const code = (s: string) => `<code>${esc(s)}</code>`;
  const uses = (es: RedisBlock['keys'][number]['writes']) => es.map(e => `${esc(e.by)} ${code(e.cmd)}${e.field ? ` → ${code(e.field)}` : ''}`).join('<br>');
  return b.keys
    .map(k => {
      const rows = k.fields.map(f => [code(f.name), f.type ? code(f.type) : '', esc(f.meaning), f.example ? code(f.example) : '']);
      const meta = [
        [T('Type', '型別'), code(k.type.toUpperCase())],
        ['TTL', esc(k.ttl || T('none', '無'))],
        ...(k.source ? [[T('Source', '來源'), code(k.source)]] : []),
        ...(k.invalidate ? [[T('Invalidated', '失效'), esc(k.invalidate)]] : []),
        ...(k.writes.length ? [[T('Written by', '寫入'), uses(k.writes)]] : []),
        ...(k.reads.length ? [[T('Read by', '讀取'), uses(k.reads)]] : []),
      ];
      return `<h4>${code(k.key)}</h4>${table([T('Field', '欄位'), T('Type', '型別'), T('Meaning', '意思'), T('Example', '範例')], rows)}<ul>${meta.map(([a, v]) => `<li><strong>${esc(a!)}</strong>: ${v}</li>`).join('')}</ul>`;
    })
    .join('');
}

/** The page's own markup for text, as plain elements any editor takes: real lists, bordered tables, no classes. */
function plain(root: HTMLElement): void {
  for (const ul of root.querySelectorAll('ul')) {
    const stack: { depth: number; list: HTMLElement }[] = [];
    for (const li of [...ul.children] as HTMLElement[]) {
      const depth = Number(/\bd(\d)\b/.exec(li.className)?.[1] ?? 0);
      const mark = li.querySelector('.mk');
      const tag = /^\d/.test(mark?.textContent ?? '') ? 'ol' : 'ul';
      mark?.remove();
      while (stack.length && (stack.at(-1)!.depth > depth || (stack.at(-1)!.depth === depth && stack.at(-1)!.list.localName !== tag))) stack.pop();
      if (stack.at(-1)?.depth !== depth) {
        const list = document.createElement(tag);
        const into = stack.at(-1)?.list.lastElementChild;
        if (into) into.append(list);
        else ul.before(list);
        stack.push({ depth, list });
      }
      stack.at(-1)!.list.append(li);
    }
    ul.remove();
  }
  for (const c of root.querySelectorAll<HTMLElement>('th,td')) c.setAttribute('style', c.localName === 'th' ? `${CELL};background:#f4f5f7` : CELL);
  for (const d of [...root.querySelectorAll('div')].reverse()) {
    if (d.querySelector('p,table,ul,ol,pre,blockquote,hr,div,h2,h3,h4')) d.replaceWith(...d.childNodes);
    else {
      const p = document.createElement('p');
      p.append(...d.childNodes);
      d.replaceWith(p);
    }
  }
  for (const e of root.querySelectorAll('*')) for (const a of [...e.attributes]) if (!['href', 'src', 'alt', 'style', 'width'].includes(a.name)) e.removeAttribute(a.name);
}

export async function confluencePage(d: DocView): Promise<ConfluencePage> {
  const rc: RC = { data: d, diff: {}, issues: new Map(), issueList: [], animIdx: 0, version: d.version, narrow: false, preview: true, fromCode: new Set() };
  const pictures: Picture[] = [];
  const root = document.createElement('div');
  const add = (html: string) => root.insertAdjacentHTML('beforeend', html);
  /** The marked place of a diagram: its HTML goes there, in an HTML macro. */
  const picture = async (what: string | null, shot: Shot | null) => {
    if (!shot) return false;
    const n = pictures.length + 1;
    const name = [T(`Picture ${n}`, `圖 ${n}`), what].filter(Boolean).join(' · ');
    pictures.push({ name, blob: shot.blob, code: shot.code, height: shot.height });
    add(`<p><strong>${esc(T(`[${name}: an HTML macro with its code goes here, ${shot.height} px high]`, `【${name}：在這裡插入 HTML macro，貼上它的碼，高度設 ${shot.height} px】`))}</strong></p>`);
    return true;
  };
  const draw = (b: Block) => (b.kind === 'flow' ? renderFlowBlock(rc, b) : b.kind === 'sequence' ? renderSeqBlock(rc, b) : b.kind === 'erd' ? renderErBlock(rc, b) : '');
  add(`<h1>${inlineHTML(d.doc.title)}</h1>`);
  await studio(async (shoot, shootSvg) => {
    let afterBlock = false;
    for (const part of d.doc.parts) {
      if (part.type === 'text') {
        const t = document.createElement('div');
        t.innerHTML = codeHTML(part.text, afterBlock);
        afterBlock = false;
        for (const f of t.querySelectorAll('figure')) {
          const src = f.querySelector('pre')!.textContent!;
          if (f.classList.contains('mmd')) {
            const m = await mermaidPicture(src);
            if (m && (await picture(null, await shootSvg(m.svg, m.w, m.h).catch(() => null)))) continue;
          }
          add(`<pre><code>${esc(src)}</code></pre>`);
        }
      }
      if (part.type !== 'node') continue;
      const n = part.node;
      afterBlock = isBlock(n);
      if (!isBlock(n)) {
        add(n.type === 'h' ? ((n.depth ?? 2) <= 2 ? `<h2>${inlineHTML(n.text)}</h2>` : `<h3>${inlineHTML(n.text)}</h3>`) : blockHTML(n.text));
        continue;
      }
      const name = viewName(viewOf(`${n.kind}:${n.id}`));
      add(`<h3>${esc(name)}</h3>`);
      if (n.error) add(`<pre><code>${esc(n.raw)}</code></pre>`);
      else if (n.kind === 'openapi') add(apiHTML(n, d.doc));
      else if (n.kind === 'redis') add(redisHTML(n));
      else {
        await picture(`${name} · ${n.id}`, await shoot(draw(n)));
        if (n.kind === 'erd') add(erHTML(n));
      }
    }
  });
  plain(root);
  add(`<p>${esc(FOOTER(d.name, d.version))}</p>`);
  const lang = getLang() === 'en' ? 'en' : 'zh';
  return { html: root.innerHTML, pictures, source: { name: 'Source · design.md', code: exportSource(d.name, d.version, d.doc, lang), height: SOURCE_HEIGHT } };
}
