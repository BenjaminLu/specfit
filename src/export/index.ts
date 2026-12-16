// The exports of one design, for the page (GET /api/export/:kind, POST
// /api/export/write) and the `specfit export` command. Each is a pure function of
// design.md, its version history and the configured language, so exporting the same
// design twice gives the same bytes. Files go to the design's export/. Writing
// handoff.md records that version as handed off; the next "changes only" handoff
// starts from it.

import { decisionRecords } from '../discuss/log.ts';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadConfig, type Lang } from '../agent.ts';
import { tildePath } from '../home.ts';
import type { DesignDoc } from '../model.ts';
import { parseDoc } from '../parse/doc.ts';
import { atomicWrite, type DesignStore } from '../store.ts';
import { changesMd, roundsBetween } from './changes.ts';
import { cleanDesign } from './clean.ts';
import { dbmlText } from './dbml.ts';
import { handoffDelta, handoffFull } from './handoff.ts';
import { words } from './i18n.ts';
import { openapiText } from './openapi.ts';

export const EXPORT_KINDS = ['handoff', 'design', 'openapi', 'dbml', 'changes'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const isExportKind = (k: string): k is ExportKind => (EXPORT_KINDS as readonly string[]).includes(k);

export interface ExportOpts {
  /** Defaults to the design's specfit.json `lang`. */
  lang?: Lang;
  /** handoff: only the changes since the last handoff, when there was one. */
  delta?: boolean;
  /** design: keep the comment markers. */
  comments?: boolean;
}

export interface Exported {
  kind: ExportKind;
  file: string;
  /** '' when the design has nothing of this kind (no OpenAPI block, no ER block). */
  text: string;
  version: number;
  lastHandoff: number | null;
  /** True when `text` is a changes-only handoff. */
  delta: boolean;
}

function langOf(store: DesignStore, opts: ExportOpts): Lang {
  if (opts.lang) return opts.lang;
  try {
    return loadConfig(store.dir).lang;
  } catch {
    return 'zh-TW';
  }
}

interface Snapshot {
  doc: DesignDoc;
  version: number;
  lastHandoff: number | null;
}

function render(store: DesignStore, s: Snapshot, kind: ExportKind, opts: ExportOpts): Exported {
  const lang = langOf(store, opts);
  const name = basename(store.dir);
  const path = tildePath(join(store.dir, 'design.md'));
  const out = (file: string, text: string, delta = false): Exported => ({ kind, file, text, version: s.version, lastHandoff: s.lastHandoff, delta });
  switch (kind) {
    case 'design':
      return opts.comments ? out('design-with-comments.md', cleanDesign(s.doc, { keepComments: true })) : out('design.md', cleanDesign(s.doc));
    case 'openapi':
      return out('openapi.yaml', openapiText(s.doc));
    case 'dbml':
      return out('schema.dbml', dbmlText(s.doc));
    case 'changes':
      return out('changes.md', changesMd(store, s.version, words(lang)));
    case 'handoff': {
      const base = s.lastHandoff;
      if (opts.delta && base !== null) {
        const text = handoffDelta(s.doc, parseDoc(store.readVersion(base)), { name, path, version: s.version, lang, baseVersion: base, rounds: roundsBetween(store, base, s.version) });
        return out('handoff-delta.md', text, true);
      }
      return out('handoff.md', handoffFull(s.doc, { name, path, version: s.version, lang, decisions: decisionRecords(store.dir).filter(d => d.confirmed) }));
    }
  }
}

const snapshot = (store: DesignStore): Snapshot => {
  const { doc, version } = store.read();
  return { doc, version, lastHandoff: store.lastHandoff() };
};

export function exportText(store: DesignStore, kind: ExportKind, opts: ExportOpts = {}): Exported {
  return render(store, snapshot(store), kind, opts);
}

export class ExportPathError extends Error {}

/**
 * The design's export/, made if missing. It must be a real folder inside the design:
 * a symlink there (which an agent could plant) would send the files elsewhere.
 */
function exportDir(store: DesignStore): string {
  const dir = join(store.dir, 'export');
  const refuse = () => new ExportPathError(`${tildePath(dir)} is not a folder inside the design (a symlink?); remove it and export again`);
  const st = lstatOrNull(dir);
  if (!st) mkdirSync(dir);
  else if (st.isSymbolicLink() || !st.isDirectory()) throw refuse();
  const real = realpathSync(dir);
  if (real !== join(realpathSync(store.dir), 'export')) throw refuse();
  return dir;
}

const lstatOrNull = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

/**
 * Writes the exports to the design's export/ and returns their paths. handoff
 * always writes the full handoff.md, plus handoff-delta.md with `delta`; design
 * always writes the clean design.md, plus design-with-comments.md with `comments`.
 * A kind with nothing to export writes no file.
 */
export function writeExports(store: DesignStore, kinds: readonly ExportKind[] = EXPORT_KINDS, opts: ExportOpts = {}): string[] {
  const s = snapshot(store);
  const dir = exportDir(store);
  const paths: string[] = [];
  const put = (x: Exported) => {
    if (!x.text) return;
    const p = join(dir, x.file);
    // Through the store's writer, so an apply round running now does not take the file for the agent's.
    atomicWrite(p, x.text);
    paths.push(p);
  };
  for (const kind of EXPORT_KINDS.filter(k => kinds.includes(k))) {
    put(render(store, s, kind, { ...opts, delta: false, comments: false }));
    if (kind === 'handoff' && opts.delta && s.lastHandoff !== null) put(render(store, s, kind, { ...opts, delta: true }));
    if (kind === 'design' && opts.comments) put(render(store, s, kind, { ...opts, comments: true }));
  }
  if (kinds.includes('handoff')) store.markHandoff(s.version);
  return paths;
}
