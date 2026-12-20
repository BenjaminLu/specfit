// The Mermaid diagrams of the document itself (a fenced `mermaid` block that is not one of
// Specfit's own), drawn by Mermaid. The library is served by Specfit, and loaded only by a
// page that has such a block. A diagram Mermaid cannot draw stays as its source.

import { Tf } from './i18n.ts';
import { esc } from './util.ts';

interface Mermaid {
  initialize(config: object): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}

let lib: Promise<Mermaid> | null = null;
const load = () =>
  (lib ??= new Promise<Mermaid>((ok, no) => {
    const s = document.createElement('script');
    s.src = '/vendor/mermaid.js';
    s.onload = () => ok((window as unknown as { mermaid: Mermaid }).mermaid);
    s.onerror = () => {
      lib = null;
      s.remove();
      no(new Error('mermaid did not load'));
    };
    document.head.append(s);
  }));

const dark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
};

/** What each source came out as in each theme; null when Mermaid could not draw it. */
const drawn = new Map<string, string | null>();
let n = 0;
let busy = false;

/** The longest source drawn (Mermaid's own limit), and the longest run of blanks in one: it reads a longer run again from each place in it. */
const MAX_SOURCE = 50_000;
const MAX_RUN = 200;

/** The source as Mermaid gets it, its long runs of blanks cut short (their ends, with the last line's indent, stay); null when it is too long to draw. */
export function drawable(src: string): string | null {
  if (src.length > MAX_SOURCE) return null;
  return src.replace(/\s+/g, r => (r.length > MAX_RUN ? r.slice(0, MAX_RUN / 2) + r.slice(-MAX_RUN / 2) : r));
}

/** Draws the Mermaid blocks under `root`; `changed` is called when one changed the height of the page. */
export async function drawMermaid(root: HTMLElement, changed: () => void): Promise<void> {
  const theme = dark() ? 'dark' : 'neutral';
  const figures = () => [...root.querySelectorAll<HTMLElement>('figure.mmd')];
  const source = (f: HTMLElement) => f.querySelector('pre')!.textContent!;
  const put = (f: HTMLElement) => {
    const svg = drawn.get(`${theme}\n${source(f)}`);
    if (!svg || f.dataset.theme === theme) return;
    f.dataset.theme = theme;
    f.querySelector('.mmd-svg')!.innerHTML = svg;
    // A wide one scrolls instead of shrinking until it cannot be read.
    const el = f.querySelector<SVGSVGElement>('.mmd-svg svg')!;
    el.style.minWidth = `${Math.round(el.viewBox.baseVal.width * 0.6)}px`;
    f.querySelector('details')!.open = false;
  };
  for (const f of figures()) {
    if (drawable(source(f)) !== null || f.querySelector('.mmd-no')) continue;
    drawn.set(`${theme}\n${source(f)}`, null);
    f.querySelector('.mmd-svg')!.insertAdjacentHTML('afterend', `<p class="mmd-no muted">${esc(Tf('This diagram is too long to draw ({n} characters; the limit is {m}). Its source is below.', '這張圖太長，畫不出來（{n} 字，上限 {m} 字）。原始碼在下面。', { n: source(f).length, m: MAX_SOURCE }))}</p>`);
  }
  figures().forEach(put);
  if (busy) return;
  busy = true;
  try {
    // Read again after each one: the page may have been drawn anew meanwhile.
    for (let f; (f = figures().find(x => !drawn.has(`${theme}\n${source(x)}`))); ) {
      const src = source(f);
      const mermaid = await load();
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme, fontFamily: getComputedStyle(document.body).fontFamily, suppressErrorRendering: true });
      const id = `mmd-${++n}`;
      const svg = await mermaid.render(id, drawable(src)!).then(r => r.svg, () => null);
      document.getElementById(`d${id}`)?.remove();
      drawn.set(`${theme}\n${src}`, svg);
      figures().forEach(put);
      changed();
    }
  } catch {
    // The library did not load: the source stays, and the next drawing of the page tries again.
  } finally {
    busy = false;
  }
  if (theme !== (dark() ? 'dark' : 'neutral')) await drawMermaid(root, changed);
}

/** A diagram as a drawing of its own, light and without HTML in it, so it can become a picture; null when Mermaid cannot draw it. */
export async function mermaidPicture(src: string): Promise<{ svg: SVGSVGElement; w: number; h: number } | null> {
  const id = `mmd-${++n}`;
  const text = drawable(src);
  if (text === null) return null;
  try {
    const mermaid = await load();
    const font = '-apple-system, "PingFang TC", "Microsoft JhengHei", "Segoe UI", sans-serif';
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', fontFamily: font, htmlLabels: false, flowchart: { htmlLabels: false }, suppressErrorRendering: true });
    const t = document.createElement('div');
    t.innerHTML = (await mermaid.render(id, text)).svg;
    const svg = t.querySelector('svg')!;
    svg.removeAttribute('style');
    const { width: w, height: h } = svg.viewBox.baseVal;
    return { svg, w, h };
  } catch {
    document.getElementById(`d${id}`)?.remove();
    return null;
  }
}

/** Calls `f` when the page turns light or dark, by its button or with the system. */
export function onTheme(f: () => void): void {
  new MutationObserver(f).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', f);
}
