// A design's references: the pages it comes from (a PRD among them), Figma files, and the repos
// of src/link.ts. Pages and Figma files are kept under `refs` in the design's `.local.json`, beside
// `links`. Specfit mirrors all of them into a `## References` section of design.md, bounded by
// marker comments, so a handed-off design carries them; only what lies between the markers is
// ever rewritten.

import { dropEnd, isNewline } from './text.ts';
import { basename } from 'node:path';
import { linkedPath, readLocal, writeLocalKey, type Link } from './link.ts';
import { REFS_END, REFS_START } from './refs-markers.ts';

export interface PageRef {
  url: string;
  kind: 'page' | 'figma';
  /** What the page is to the design: the PRD it is written from, or a design it sits beside. */
  role?: 'prd' | 'design';
  /** Whether a refresh looks at the page again; a Figma file is never followed. */
  follow: boolean;
  /** The Confluence version last taken in, and where it came from. */
  seen?: Seen;
  /** The newest version a check found, when it is newer than `seen`. */
  latest?: number;
}

/** What was read of a page: its version, the source text kept for it, and, for a Specfit design, its version and name. */
export interface Seen {
  version: number;
  source: string;
  design?: number;
  name?: string;
}

/** A reference as it is given: its follow state is set when it is added. */
export type NewRef = Pick<PageRef, 'url' | 'kind' | 'role'>;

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
    const kind = r.kind === 'figma' ? 'figma' : 'page';
    const role = r.role === 'prd' || r.role === 'design' ? r.role : (x as { prd?: unknown }).prd === true ? 'prd' : undefined;
    const sn = r.seen as Partial<Seen> | undefined;
    const seen = sn && typeof sn.version === 'number' && typeof sn.source === 'string' ? { version: sn.version, source: sn.source, ...(typeof sn.design === 'number' ? { design: sn.design } : {}), ...(typeof sn.name === 'string' ? { name: sn.name } : {}) } : undefined;
    out.push({
      url: r.url,
      kind,
      ...(role && kind === 'page' ? { role } : {}),
      follow: kind === 'page' && (typeof r.follow === 'boolean' ? r.follow : true),
      ...(seen ? { seen } : {}),
      ...(typeof r.latest === 'number' ? { latest: r.latest } : {}),
    });
  }
  return out;
}

const writeRefs = (dir: string, refs: PageRef[]) => writeLocalKey(dir, 'refs', refs);

/** Adds a reference; the same address again changes nothing. Returns whether it was new. */
export function addRef(dir: string, ref: NewRef): boolean {
  const refs = readRefs(dir);
  if (refs.some(r => r.url === ref.url)) return false;
  const role = ref.kind === 'page' ? ref.role : undefined;
  writeRefs(dir, [...refs, { url: ref.url, kind: ref.kind, ...(role ? { role } : {}), follow: ref.kind === 'page' }]);
  return true;
}

export function removeRef(dir: string, url: string): boolean {
  const refs = readRefs(dir);
  const left = refs.filter(r => r.url !== url);
  if (left.length === refs.length) return false;
  writeRefs(dir, left);
  return true;
}

/** Changes one reference by `change`. Returns whether the address is a reference. */
function updateRef(dir: string, url: string, change: (r: PageRef) => PageRef): boolean {
  const refs = readRefs(dir);
  if (!refs.some(r => r.url === url)) return false;
  writeRefs(dir, refs.map(r => (r.url === url ? change(r) : r)));
  return true;
}

/** Gives a page a role, or none. Returns whether the address is a reference. */
export function setRole(dir: string, url: string, role: 'prd' | 'design' | null): boolean {
  return updateRef(dir, url, ({ role: _, ...r }) => (role && r.kind === 'page' ? { ...r, role } : r));
}

/** Follows a page, or stops; what was seen stays. A Figma file is never followed. */
export function setFollow(dir: string, url: string, follow: boolean): boolean {
  return updateRef(dir, url, r => ({ ...r, follow: follow && r.kind === 'page' }));
}

/** Records the version taken in (null forgets it) and, when given, the newest version found (null forgets that). */
export function setSeen(dir: string, url: string, seen: Seen | null, latest?: number | null): boolean {
  return updateRef(dir, url, ({ seen: _s, latest: _l, ...r }) => {
    const keep = latest === undefined ? _l : latest;
    return { ...r, ...(seen ? { seen } : {}), ...(typeof keep === 'number' ? { latest: keep } : {}) };
  });
}

/** The section, markers included; nothing to list gives ''. */
export function referencesMarkdown(refs: PageRef[], links: Link[]): string {
  if (!refs.length && !links.length) return '';
  const lines = [
    ...refs.map(r => `- ${r.kind === 'figma' ? 'Figma' : r.role === 'prd' ? 'PRD' : r.role === 'design' ? 'Design' : 'Page'}: [${shortUrl(r.url)}](${r.url})${r.seen ? ` · v${r.seen.version}` : ''}`),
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
    return (head.endsWith('\n') ? `${dropEnd(head, isNewline)}\n` : head) + (tail.trim() ? tail.replace(/^\n+/, '\n') : '');
  }
  if (!section) return md;
  return `${dropEnd(md, isNewline)}\n\n${section}\n`;
}
