// The Specfit source of a design exported to Confluence: a macro that holds design.md as it
// stood, and a footer line that names the design and its version. Read back by `specfitSource`.

import type { DesignDoc } from './model.ts';
import { withoutComments } from './parse/comments.ts';
import { serializeDoc } from './parse/doc.ts';

export interface SpecfitSource {
  name: string;
  version: number;
  /** design.md as exported; null when only the footer line was found. */
  md: string | null;
}

/** The footer line of an exported design. */
export const FOOTER = (name: string, version: number) => `Specfit design · ${name} · version ${version}`;

const ESCAPES: [string, string][] = [['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;']];
const escape = (s: string) => ESCAPES.reduce((t, [c, e]) => t.split(c).join(e), s);
/** The reverse of `escape`, `&amp;` last so that `&amp;lt;` reads back as `&lt;`. */
const unescape = (s: string) => [...ESCAPES].reverse().reduce((t, [c, e]) => t.split(e).join(c), s);

/** The macro's HTML: a collapsed block holding design.md. The summary is English in both languages: machines read it too. */
export function sourceMacro(name: string, version: number, md: string, _lang: 'en' | 'zh'): string {
  return `<details><summary>Specfit source (design.md, version ${version})</summary><pre data-specfit-source="${escape(name)}" data-version="${version}">${escape(md)}</pre></details>`;
}

/** The macro for a design as it is exported: its text without the captain's comments, which stay on this machine. */
export const exportSource = (name: string, version: number, doc: DesignDoc, lang: 'en' | 'zh'): string => sourceMacro(name, version, serializeDoc(withoutComments(doc)), lang);

const SOURCE = /<pre\b[^>]*?\sdata-specfit-source="([^"]*)"[^>]*?\sdata-version="(\d+)"[^>]*>([\s\S]*?)<\/pre>/;
const FOOTER_LINE = /Specfit design · ([^·<]+?) · version (\d+)/;

/** The design a page's HTML says it is: from the source macro, else from the footer line; null for any other page. */
export function specfitSource(html: string): SpecfitSource | null {
  const m = SOURCE.exec(html);
  if (m) return { name: unescape(m[1]!), version: Number(m[2]), md: unescape(m[3]!) };
  const f = FOOTER_LINE.exec(html);
  return f ? { name: unescape(f[1]!.trim()), version: Number(f[2]), md: null } : null;
}
