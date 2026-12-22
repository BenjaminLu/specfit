// A design's references: the pages it comes from (a PRD among them), Figma files, and the repos
// of src/link.ts. Pages and Figma files are kept under `refs` in the design's `.local.json`, beside
// `links`. Specfit mirrors all of them into a `## References` section of design.md, bounded by
// marker comments, so a handed-off design carries them; only what lies between the markers is
// ever rewritten.

import { dropEnd, isNewline } from './text.ts';
import { basename } from 'node:path';
import { linkedPath, readLocal, writeLocalKey, type Link } from './link.ts';
import { REFS_END, REFS_START } from './refs-markers.ts';
import { parseIssueUrl } from './issues.ts';

/**
 * What a reference is: a Confluence `page`, a `figma` file, a GitHub `issue` (an issue or a pull request,
 * src/issues.ts), or a `link` to anything else. A Figma file and a link are only links.
 */
export type RefKind = 'page' | 'figma' | 'issue' | 'link';

/** What the last snapshot of an issue said, and when it was taken. */
export interface IssueMeta {
  title: string;
  state: string;
  comments: number;
  at: string;
}

export interface PageRef {
  url: string;
  kind: RefKind;
  /** What the page is to the design: the PRD it is written from, or a design it sits beside. */
  role?: 'prd' | 'design';
  /** Whether a refresh looks at the page again; a Figma file is never followed. */
  follow: boolean;
  /** The Confluence version last taken in, and where it came from. */
  seen?: Seen;
  /** The newest version a check found, when it is newer than `seen`. */
  latest?: number;
  /** An issue's last snapshot; its `seen` counts the snapshots and names the file. */
  issue?: IssueMeta;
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

export function refKind(url: string): RefKind {
  const h = host(url);
  if (h === 'figma.com' || h.endsWith('.figma.com')) return 'figma';
  if (parseIssueUrl(url)) return 'issue';
  return h.endsWith('.atlassian.net') && /^\/wiki(?:\/|$)/.test(pathOf(url)) ? 'page' : 'link';
}

/** Whether a check reads it: a Confluence page or a GitHub issue. */
export const followable = (kind: RefKind) => kind === 'page' || kind === 'issue';

/** A page that is not on Confluence (a PRD kept as a link) cannot be read, so it is never followed. */
const readable = (kind: RefKind, url: string) => kind !== 'page' || refKind(url) === 'page';

/** One address per issue: `www.`, a trailing `/files`, a query or the case of its owner and repo make the same issue. Any other address as it is. */
export function canonicalUrl(url: string): string {
  const a = parseIssueUrl(url);
  return a ? `https://github.com/${a.owner.toLowerCase()}/${a.repo.toLowerCase()}/${a.pull ? 'pull' : 'issues'}/${a.number}` : url;
}

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
};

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
    const given = x as Partial<PageRef> | null;
    // An issue kept under another address of it (www, /files, another case) is read as its one address.
    const r = given && typeof given.url === 'string' ? { ...given, url: canonicalUrl(given.url) } : given;
    if (!r || typeof r.url !== 'string' || !/^https?:\/\//.test(r.url) || out.some(o => o.url === r.url)) continue;
    // An issue address kept as a page before issues were read is an issue now.
    const role0 = r.role === 'prd' || r.role === 'design' ? r.role : (x as { prd?: unknown }).prd === true ? 'prd' : undefined;
    // Before links, every address that was not Figma was kept as a page: an issue is an issue now, and any other
    // address that is not on Confluence a link, unless it has a role (src/prd.ts keeps such a PRD as a link of its own).
    const kind: RefKind = r.kind === 'figma' || r.kind === 'link' ? r.kind : parseIssueUrl(r.url) ? 'issue' : refKind(r.url) === 'link' && !role0 ? 'link' : 'page';
    const im = r.issue as Partial<IssueMeta> | undefined;
    const issue = kind === 'issue' && im && typeof im.title === 'string' && typeof im.state === 'string' && typeof im.comments === 'number' && typeof im.at === 'string' ? { title: im.title, state: im.state, comments: im.comments, at: im.at } : undefined;
    const role = r.role === 'prd' || r.role === 'design' ? r.role : (x as { prd?: unknown }).prd === true ? 'prd' : undefined;
    const sn = r.seen as Partial<Seen> | undefined;
    const seen = sn && typeof sn.version === 'number' && typeof sn.source === 'string' ? { version: sn.version, source: sn.source, ...(typeof sn.design === 'number' ? { design: sn.design } : {}), ...(typeof sn.name === 'string' ? { name: sn.name } : {}) } : undefined;
    out.push({
      url: r.url,
      kind,
      ...(role && kind === 'page' ? { role } : {}),
      follow: followable(kind) && readable(kind, r.url) && (typeof r.follow === 'boolean' ? r.follow : true),
      ...(seen ? { seen } : {}),
      ...(typeof r.latest === 'number' && kind === 'page' ? { latest: r.latest } : {}),
      ...(issue ? { issue } : {}),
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
  writeRefs(dir, [...refs, { url: ref.url, kind: ref.kind, ...(role ? { role } : {}), follow: followable(ref.kind) && readable(ref.kind, ref.url) }]);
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
  return updateRef(dir, url, r => ({ ...r, follow: follow && followable(r.kind) && readable(r.kind, r.url) }));
}

/** Records the version taken in (null forgets it) and, when given, the newest version found (null forgets that). */
export function setSeen(dir: string, url: string, seen: Seen | null, latest?: number | null): boolean {
  return updateRef(dir, url, ({ seen: _s, latest: _l, ...r }) => {
    const keep = latest === undefined ? _l : latest;
    return { ...r, ...(seen ? { seen } : {}), ...(typeof keep === 'number' ? { latest: keep } : {}) };
  });
}

/** An issue's new snapshot: `seen` names the file, `issue` what it said. */
export function setIssueSnapshot(dir: string, url: string, seen: Seen, issue: IssueMeta): boolean {
  return updateRef(dir, url, ({ seen: _s, latest: _l, issue: _i, ...r }) => ({ ...r, seen, issue }));
}

const LABEL: Record<RefKind, string> = { page: 'Page', figma: 'Figma', issue: 'Issue', link: 'Link' };
const label = (r: PageRef) => (r.role === 'prd' ? 'PRD' : r.role === 'design' ? 'Design' : r.kind === 'issue' && parseIssueUrl(r.url)?.pull ? 'PR' : LABEL[r.kind]);

/** The section, markers included; nothing to list gives ''. */
export function referencesMarkdown(refs: PageRef[], links: Link[]): string {
  if (!refs.length && !links.length) return '';
  const lines = [
    // An issue's snapshot count is not a version anyone else knows: it is left out.
    ...refs.map(r => `- ${label(r)}: [${shortUrl(r.url)}](${r.url})${r.seen && r.kind === 'page' ? ` · v${r.seen.version}` : ''}`),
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
