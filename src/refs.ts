// A design's references: the pages it comes from (a PRD among them), Figma files, and the repos
// of src/link.ts. Pages and Figma files are kept under `refs` in the design's `.local.json`, beside
// `links`. Specfit mirrors all of them into a `## References` section of design.md, bounded by
// marker comments, so a handed-off design carries them; only what lies between the markers is
// ever rewritten.

import { basename } from 'node:path';
import { linkedPath, readLocal, writeLocalKey, type Link } from './link.ts';
import { REFS_END, REFS_START } from './refs-markers.ts';

export interface PageRef {
  url: string;
  kind: 'page' | 'figma';
  /** The page is a PRD the design is written from. */
  prd?: true;
}

export { REFS_END, REFS_START };

const host = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export function refKind(url: string): 'page' | 'figma' {
  const h = host(url);
  return h === 'figma.com' || h.endsWith('.figma.com') ? 'figma' : 'page';
}

/** The address as the section shows it: the host, then the last two parts of the path. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    return parts.length > 2 ? `${u.host}/…/${parts.slice(-2).join('/')}` : `${u.host}${parts.length ? `/${parts.join('/')}` : ''}`;
  } catch {
    return url;
  }
}

export function readRefs(dir: string): PageRef[] {
  const raw = readLocal(dir).refs;
  if (!Array.isArray(raw)) return [];
  const out: PageRef[] = [];
  for (const x of raw) {
    const r = x as Partial<PageRef> | null;
    if (!r || typeof r.url !== 'string' || !/^https?:\/\//.test(r.url) || out.some(o => o.url === r.url)) continue;
    out.push({ url: r.url, kind: r.kind === 'figma' ? 'figma' : 'page', ...(r.prd === true ? { prd: true as const } : {}) });
  }
  return out;
}

const writeRefs = (dir: string, refs: PageRef[]) => writeLocalKey(dir, 'refs', refs);

/** Adds a reference; the same address again changes nothing. Returns whether it was new. */
export function addRef(dir: string, ref: PageRef): boolean {
  const refs = readRefs(dir);
  if (refs.some(r => r.url === ref.url)) return false;
  writeRefs(dir, [...refs, { url: ref.url, kind: ref.kind, ...(ref.prd ? { prd: true as const } : {}) }]);
  return true;
}

export function removeRef(dir: string, url: string): boolean {
  const refs = readRefs(dir);
  const left = refs.filter(r => r.url !== url);
  if (left.length === refs.length) return false;
  writeRefs(dir, left);
  return true;
}

/** Marks a page as a PRD, or not. Returns whether the address is a reference. */
export function setPrd(dir: string, url: string, prd: boolean): boolean {
  const refs = readRefs(dir);
  if (!refs.some(r => r.url === url)) return false;
  writeRefs(dir, refs.map(r => (r.url !== url ? r : { url: r.url, kind: r.kind, ...(prd ? { prd: true as const } : {}) })));
  return true;
}

/** The section, markers included; nothing to list gives ''. */
export function referencesMarkdown(refs: PageRef[], links: Link[]): string {
  if (!refs.length && !links.length) return '';
  const lines = [
    ...refs.map(r => `- ${r.kind === 'figma' ? 'Figma' : r.prd ? 'PRD' : 'Page'}: [${shortUrl(r.url)}](${r.url})`),
    ...links.map(l => `- Repo: \`${basename(linkedPath(l)) || l.repo}\` @ \`${l.branch}\``),
  ];
  return [REFS_START, '## References', '', ...lines, REFS_END].join('\n');
}

/** `md` with its section replaced by `section`; with none there, added at the end; '' removes it. */
export function withReferences(md: string, section: string): string {
  // The section is the last end marker and the start marker nearest before it: a start whose end was lost
  // (an edit, another round) is the captain's text now, and never the beginning of what gets replaced.
  const b = md.lastIndexOf(REFS_END);
  const a = b < 0 ? -1 : md.lastIndexOf(REFS_START, b);
  if (a >= 0 && b >= 0) {
    const head = md.slice(0, a);
    const tail = md.slice(b + REFS_END.length);
    if (section) return head + section + tail;
    // Removed: the blank line before it goes with it.
    return head.replace(/\n+$/, '\n') + (tail.trim() ? tail.replace(/^\n+/, '\n') : '');
  }
  if (!section) return md;
  return `${md.replace(/\n*$/, '')}\n\n${section}\n`;
}
