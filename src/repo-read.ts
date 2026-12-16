// What a design reads from the repos it is linked to (src/link.ts): the files that describe a
// repo's data and API, as of the latest commit of the linked branch, whatever is checked out.
// It goes through git plumbing (ls-tree, cat-file) and never touches a work tree, so nothing is
// written, no fsmonitor starts, and a symlink in the tree cannot lead out of the repo. The
// selection rules are the ones `repoContext` (src/importer.ts) uses for a work tree.

import { basename } from 'node:path';
import { git, hasBranch, isWorkTree, linkedPath, readLinksDetailed, type Link } from './link.ts';

const CODE = /\.(ts|tsx|js|mjs|cjs|py|rb|go|java|kt|rs|php|cs|ex|exs|scala|sql)$/i;
export const SKIP = /(^|\/)(node_modules|vendor|dist|build|\.[^/]+)\/|(\.|_)(test|spec)\.|(^|\/)__tests__\//i;
/** Never copied, whatever the folder: data and secrets are not the schema. */
export const DENY = /seed|dump|backup|secret|credential|password|\.env/i;
export const MAX_REPO_FILES = 40;
export const MAX_REPO_FILE = 100 * 1024;
export const MAX_REPO_BYTES = 400 * 1024;

/** How much a repo file tells about the ER and API: 3 a schema or API description, 2 models and migrations, 1 routes. */
export function repoRank(p: string): number {
  if (SKIP.test(p) || DENY.test(p)) return 0;
  if (/(^|\/)(openapi|swagger)[^/]*\.(ya?ml|json)$/i.test(p) || /\.(sql|prisma|dbml)$/i.test(p) || /(^|\/)schema\.(rb|graphql|gql)$/i.test(p)) return 3;
  if (CODE.test(p) && /(^|\/)(migrations?|migrate|db|schemas?|models?|entities|entity)\//i.test(p)) return 2;
  if (CODE.test(p) && (/(^|\/)(routes?|routers?|controllers?|handlers?|api|endpoints?)\//i.test(p) || /(^|\/)(routes?|router|controllers?|handlers?)\.[a-z]+$/i.test(p))) return 1;
  return 0;
}


export interface Limit {
  files: number;
  bytes: number;
}

const enc = encodeURIComponent;

/**
 * The folder each link's files sit in, `<repo folder>@<branch>`, safe as a path whatever the branch (`feat/booking`
 * is `feat%2Fbooking`) and distinct per link; a number follows the folder of a second repo with the same folder name.
 */
function labelsOf(links: Link[]): string[] {
  const owner = new Map<string, string[]>(); // lower-case folder name -> the repos that have it
  const taken = new Set<string>();
  return links.map(l => {
    const path = linkedPath(l);
    const folder = basename(path) || 'repo';
    const repos = owner.get(folder.toLowerCase()) ?? [];
    if (!repos.includes(path)) repos.push(path);
    owner.set(folder.toLowerCase(), repos);
    const n = repos.indexOf(path) + 1;
    let label = `${enc(folder)}${n > 1 ? `-${n}` : ''}@${enc(l.branch)}`;
    for (let k = 2; taken.has(label.toLowerCase()); k++) label = `${enc(folder)}${n > 1 ? `-${n}` : ''}@${enc(l.branch)}-${k}`; // two branches that differ in case only
    taken.add(label.toLowerCase());
    return label;
  });
}

/** The files of one link's branch, best first, within `limit`, as `path` (relative to the linked folder) -> bytes. */
function readBranch(link: Link, limit: Limit): { files: Map<string, Uint8Array> } | { note: string } {
  const where = `${basename(linkedPath(link)) || 'repo'} on ${link.branch}`;
  if (!isWorkTree(link.repo)) return { note: `The linked repo is not there any more: ${link.repo}` };
  if (!hasBranch(link.repo, link.branch)) return { note: `The branch is not there any more: ${where}` };
  // A linked subfolder limits reading to it, with paths relative to it.
  const ls = git(link.repo, ['ls-tree', '-r', '-z', '-l', `refs/heads/${link.branch}:${link.path ?? ''}`]);
  if (ls.status !== 0) return { note: `Nothing could be read from ${where}` };
  const entries: { p: string; sha: string; size: number; rank: number }[] = [];
  for (const rec of String(ls.stdout).split('\0')) {
    const m = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t([^]*)$/.exec(rec);
    if (!m) continue;
    const [, mode, type, sha, size, p] = m as unknown as string[];
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue; // a symlink or a submodule is skipped
    const rank = repoRank(p!);
    if (rank > 0 && Number(size) <= MAX_REPO_FILE) entries.push({ p: p!, sha: sha!, size: Number(size), rank });
  }
  entries.sort((a, b) => b.rank - a.rank || (a.p < b.p ? -1 : 1));
  const files = new Map<string, Uint8Array>();
  // Paths a working folder could not hold apart (case, Unicode normalisation), or would refuse.
  const taken = new Set<string>();
  const dirs = new Set<string>();
  let total = 0;
  for (const { p, sha, size } of entries) {
    if (files.size >= limit.files) break;
    const segs = p.split('/');
    if (p.includes('\\') || p !== p.normalize('NFC') || segs.some(x => !x || x === '.' || x === '..')) continue;
    const key = p.toLowerCase();
    const prefixes = segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join('/').toLowerCase());
    if (taken.has(key) || dirs.has(key) || prefixes.some(d => taken.has(d)) || total + size > limit.bytes) continue;
    const blob = git(link.repo, ['cat-file', 'blob', sha], { binary: true });
    if (blob.status !== 0) continue;
    const bytes = blob.stdout as Buffer;
    files.set(p, new Uint8Array(bytes));
    total += bytes.length;
    taken.add(key);
    for (const d of prefixes) dirs.add(d);
  }
  return { files };
}

/**
 * The files a design reads from its links: each link's branch as of its latest commit, keyed
 * `<repo folder>@<branch>/<path in the repo>`. `limit` (default 40 files, 400 KB) is the total: it is shared
 * evenly over the links that can be read. A repo or branch that is gone is one line in `notes`, and the rest are still read.
 */
export function linkedFiles(dir: string, limit: Limit = { files: MAX_REPO_FILES, bytes: MAX_REPO_BYTES }): { files: Map<string, Uint8Array>; notes: string[] } {
  const { links } = readLinksDetailed(dir);
  const labels = labelsOf(links);
  const files = new Map<string, Uint8Array>();
  const notes: string[] = [];
  const live = links.filter(l => isWorkTree(l.repo) && hasBranch(l.repo, l.branch)).length || 1;
  const each = { files: Math.max(1, Math.floor(limit.files / live)), bytes: Math.floor(limit.bytes / live) };
  links.forEach((l, i) => {
    const r = readBranch(l, each);
    if ('note' in r) notes.push(r.note);
    else for (const [p, b] of r.files) files.set(`${labels[i]}/${p}`, b);
  });
  return { files, notes };
}
