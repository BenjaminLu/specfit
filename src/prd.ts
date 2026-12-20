// A design written from a PRD: `<design>/prd.json` says where it stands. The PRD itself is kept as
// it came, in source/ (src/importer.ts); the pieces of work the agent saw in it (src/scope.ts),
// the part the captain picked, and the version the last generate round made (src/generate.ts).
// A broken file is no state, with the reason, not a crash.

import { readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parsePageUrl, readPage, type Page } from './confluence.ts';
import { ImportError, saveSource, slugName, toMarkdown } from './importer.ts';
import { readRefs, type Seen } from './refs.ts';
import { parseDoc } from './parse/doc.ts';
import { atomicWrite } from './store.ts';

export const PRD_FILE = 'prd.json';

export interface Piece {
  id: string;
  title: string;
  summary: string;
}

export interface PrdState {
  /** File names under source/, oldest first. */
  sources: string[];
  /** Null until the agent proposed them. */
  pieces: Piece[] | null;
  /** Null until the captain decided. */
  scope: { picked: string[]; note: string } | null;
  /** The version the last generate round made. */
  generated: number | null;
  /** The PRD addresses that round was written from: a reference added or removed since shows. */
  generatedFrom?: string[];
}

export function readPrdDetailed(dir: string): { state: PrdState | null; problem?: string } {
  let text: string;
  try {
    text = readFileSync(join(dir, PRD_FILE), 'utf8');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return { state: null };
    return { state: null, problem: e instanceof Error ? e.message : String(e) };
  }
  let j: Partial<PrdState> | null;
  try {
    j = JSON.parse(text) as Partial<PrdState> | null;
  } catch (e) {
    return { state: null, problem: e instanceof Error ? e.message : String(e) };
  }
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
  const piece = (p: unknown): p is Piece => !!p && typeof p === 'object' && ['id', 'title', 'summary'].every(k => typeof (p as Record<string, unknown>)[k] === 'string');
  if (!j || typeof j !== 'object' || !strings(j.sources)) return { state: null, problem: 'sources is not a list of file names' };
  if (j.pieces !== null && !(Array.isArray(j.pieces) && j.pieces.every(piece))) return { state: null, problem: 'pieces is not a list of pieces' };
  if (j.scope !== null && !(j.scope && strings(j.scope.picked) && typeof j.scope.note === 'string')) return { state: null, problem: 'scope is not picked pieces and a note' };
  if (j.generated !== null && typeof j.generated !== 'number') return { state: null, problem: 'generated is not a version' };
  return {
    state: {
      sources: j.sources,
      pieces: j.pieces ?? null,
      scope: j.scope ?? null,
      generated: j.generated ?? null,
      ...(strings(j.generatedFrom) ? { generatedFrom: j.generatedFrom } : {}),
    },
  };
}

export const readPrd = (dir: string): PrdState | null => readPrdDetailed(dir).state;

export function writePrd(dir: string, s: PrdState): void {
  atomicWrite(join(dir, PRD_FILE), `${JSON.stringify(s, null, 2)}\n`);
}

/** The PRD sources as the agent gets them: each converted to Markdown, `prd/<n>-<title>.md`. A source gone from source/ is skipped. */
export function prdMarkdown(dir: string, s: PrdState | null = readPrd(dir)): { name: string; md: string }[] {
  const out: { name: string; md: string }[] = [];
  for (const src of s?.sources ?? []) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(dir, src));
    } catch {
      continue;
    }
    const md = toMarkdown(src, bytes);
    const title = parseDoc(md).title.trim() || basename(src, extname(src));
    out.push({ name: `prd/${out.length + 1}-${slugName(title) || 'prd'}.md`, md });
  }
  return out;
}

/** A source that came from a page address (readPage names it so; a check adds -v<version>), not from a file the captain gave. */
const FROM_PAGE = /^source\/confluence-\d+(?:-v\d+)?(?:-\d+)?\.html$/;

/**
 * Reads every PRD reference again, for a regenerate: each Confluence page as a new source, beside the
 * sources that came from files. A page that cannot be read throws ImportError naming its address, and
 * nothing is saved; a PRD reference that is not a Confluence page is kept as a link and said in `notes`.
 * The caller writes the returned sources into prd.json, and, once the design is written from them, each
 * page's `seen` (`version` asks for a page's version when its answer had none).
 */
export async function refreshSources(
  dir: string,
  read: (address: string, say: (l: string) => void) => Promise<Page> = readPage,
  version?: (address: string, say: (l: string) => void) => Promise<number>,
  /** Called once the pages are read, before anything is saved; it throws to stop there (the design was closed meanwhile). */
  beforeSave?: () => void,
): Promise<{ sources: string[]; notes: string[]; seen: { url: string; seen: Seen }[] }> {
  const s = readPrd(dir);
  if (!s) throw new ImportError('this design was not written from a PRD', 'notFile');
  const notes: string[] = [];
  const pages: { url: string; page: Page; version: number | null }[] = [];
  for (const r of readRefs(dir).filter(x => x.role === 'prd')) {
    try {
      parsePageUrl(r.url);
    } catch {
      notes.push(`${r.url}: kept as a link, not read (only Confluence pages are read)`);
      continue;
    }
    try {
      const page = await read(r.url, () => {});
      pages.push({ url: r.url, page, version: page.version ?? (version ? await version(r.url, () => {}) : null) });
    } catch (e) {
      throw new ImportError(`${r.url} could not be read: ${e instanceof Error ? e.message : String(e)}`, e instanceof ImportError ? e.code : 'unsupported');
    }
  }
  // Read them all first: one that fails leaves source/ as it was.
  beforeSave?.();
  // A page's source is named with its version, as a check names it: confluence-<id>-v<version>.html.
  const fresh = pages.map(p => saveSource(dir, p.version === null ? p.page.input.filename : p.page.input.filename.replace(/(\.[^.]*)?$/, `-v${p.version}$1`), p.page.input.bytes));
  const kept = s.sources.filter(x => !FROM_PAGE.test(x) || !pages.length);
  const seen = pages.flatMap((p, i) => (p.version === null ? [] : [{ url: p.url, seen: { version: p.version, source: fresh[i]! } }]));
  return { sources: [...new Set([...kept, ...fresh])], notes, seen };
}
