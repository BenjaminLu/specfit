// Checking the followed Confluence pages for new versions. A page seen for the first time is read whole and
// kept in source/ as its baseline; after that only its version is asked, and a newer one is noted as `latest`.
// A check writes only .local.json and source/, never design.md, so it can run beside a round.

import { readPage, readPageVersion, type Page } from './confluence.ts';
import { saveSource } from './importer.ts';
import { readRefs, setRole, setSeen, type PageRef } from './refs.ts';

/** Where pages are read from; the tests give a fake. */
export interface Pages {
  read(address: string, say: (l: string) => void): Promise<Page>;
  version(address: string, say: (l: string) => void): Promise<number>;
}

export const livePages: Pages = { read: readPage, version: readPageVersion };

export interface CheckResult {
  url: string;
  state: 'baseline' | 'same' | 'updated' | 'failed';
  version?: number;
  error?: string;
}

const quiet = () => {};

/** The page's own filename with the version in it: confluence-<id>.html becomes confluence-<id>-v<version>.html. */
const versioned = (filename: string, version: number) => filename.replace(/(\.[^.]*)?$/, `-v${version}$1`);

const stopped = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException('the check was stopped', 'AbortError');
};

/** The reference as it is now, when it is still a followed page: what a write may go ahead on. */
function stillFollowed(dir: string, url: string): PageRef {
  const ref = readRefs(dir).find(r => r.url === url);
  if (!ref || ref.kind !== 'page' || !ref.follow) throw new Error('the page was removed or is no longer followed while it was read');
  return ref;
}

async function checkOne(dir: string, pages: Pages, ref: PageRef, signal?: AbortSignal): Promise<CheckResult> {
  if (!ref.seen) {
    const page = await pages.read(ref.url, quiet);
    const version = page.version ?? (await pages.version(ref.url, quiet));
    stopped(signal);
    const now = stillFollowed(dir, ref.url);
    const source = saveSource(dir, versioned(page.input.filename, version), page.input.bytes);
    // The role first: a throw between the two never leaves a page seen without its role.
    if (page.design && !now.role) setRole(dir, ref.url, 'design');
    setSeen(dir, ref.url, { version, source, ...(page.design ? { design: page.design.version } : {}) });
    return { url: ref.url, state: 'baseline', version };
  }
  const latest = await pages.version(ref.url, quiet);
  stopped(signal);
  const now = stillFollowed(dir, ref.url);
  if (latest > now.seen!.version) {
    setSeen(dir, ref.url, now.seen!, latest);
    return { url: ref.url, state: 'updated', version: latest };
  }
  return { url: ref.url, state: 'same', version: latest };
}

/**
 * Goes through the followed pages one after another (only `only`, when given); a page that fails is
 * reported and writes nothing, and the others still go. `after` hears each result as it comes.
 * `signal` stops it between pages and before each write; a stopped check reports nothing more.
 */
export async function checkRefs(dir: string, pages: Pages, only?: string, after: (r: CheckResult) => void = quiet, signal?: AbortSignal): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const ref of readRefs(dir)) {
    if (signal?.aborted) break;
    if (ref.kind !== 'page' || !ref.follow || (only && ref.url !== only)) continue;
    let r: CheckResult;
    try {
      r = await checkOne(dir, pages, ref, signal);
    } catch (e) {
      if (signal?.aborted) break;
      r = { url: ref.url, state: 'failed', error: e instanceof Error ? e.message : String(e) };
    }
    out.push(r);
    try {
      after(r);
    } catch (e) {
      console.error('specfit:', e);
    }
  }
  return out;
}
