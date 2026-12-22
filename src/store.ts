// DesignStore: the only code that writes design.md. Every write is a version
// (`.history/<v>.md` holds each version's full text; `history.json` the index and
// the cursor), so the captain can undo any of them.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { assignIds } from './ids.ts';
import { isBlock } from './model.ts';
import type { Comment, CommentStatus, DesignDoc, Part } from './model.ts';
import { parseDoc, serializeDoc } from './parse/doc.ts';
import { PENDING_RE } from './points.ts';

export interface VersionEntry {
  v: number;
  at: string;
  note: string;
  handoff?: true;
}
interface HistoryFile {
  versions: VersionEntry[];
  cursor: number;
  /** Next version number to issue; never goes back, even after a redo tail is dropped. */
  nextV?: number;
  /** Next comment number; never goes back, even when the highest comment is deleted. */
  nextCommentN?: number;
  /**
   * Every version handed off, oldest first. Kept apart from `versions`, whose redo tail an
   * undo and a new edit drop: the handoff stays the base of the next delta (its snapshot is kept).
   */
  handoffs?: number[];
}

export class StaleError extends Error {
  constructor() {
    super('design.md changed since it was read');
    this.name = 'StaleError';
  }
}

/** The highest comment number (`c<n>`) in a design's text; 0 when it has none. */
export const maxCommentN = (text: string) => {
  let n = 0;
  for (const m of text.matchAll(/@sf-comment[^>]*?\bid=c(\d+)\b/g)) n = Math.max(n, Number(m[1]));
  return n;
};

const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

// The hash of what this process's stores last wrote to each file, so an apply
// round can tell the store's own writes during an agent run from anyone else's.
const lastWrite = new Map<string, string>();

/** True when `hash` is what a DesignStore in this process last wrote to `path`. */
export const storeWrote = (path: string, hash: string) => lastWrite.get(resolve(path)) === hash;

/** Records a write Specfit made to `path` itself. */
export const recordWrite = (path: string, data: string | Uint8Array) => void lastWrite.set(resolve(path), sha(data));

const GONE = 'gone';
/** Records that Specfit itself removed the file at `path` (or moved it away). */
export const recordGone = (path: string) => void lastWrite.set(resolve(path), GONE);
/** True when what Specfit last did to `path` was to remove it. */
export const storeRemoved = (path: string) => lastWrite.get(resolve(path)) === GONE;

// The design folders an agent turn with a shell is running in (src/sdk.ts). There a change to design.md
// that Specfit did not write is the agent's: it is never taken as a manual edit, and the store goes on from
// the last version; the turn's check (src/turn-guard.ts) puts it back and fails the turn.
const holding = new Map<string, number>();

/** Per held folder, where the foreign texts Specfit wrote over went (src/turn-guard.ts names them in the turn's result). */
const aside = new Map<string, string[]>();

/** The copies made aside in `dir` since the last call, and forgets them. */
export function takeAside(dir: string): string[] {
  const d = resolve(dir);
  const out = aside.get(d) ?? [];
  aside.delete(d);
  return out;
}

/**
 * Before Specfit writes `path` in a held folder: a foreign text there (the agent's, or an editor's) is copied to
 * `<dir>/.trash/turn-<date>/<name>/<file>` first, so writing over it loses nothing.
 */
function keepAside(dir: string, path: string): void {
  const d = resolve(dir);
  if (!holding.has(d)) return;
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return;
  }
  if (storeWrote(path, sha(bytes))) return;
  const at = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const when = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  let bin = join(d, '.trash', `turn-${when}`);
  for (let n = 2; existsSync(join(bin, basename(d), basename(path))); n++) bin = join(d, '.trash', `turn-${when}-${n}`);
  const to = join(bin, basename(d), basename(path));
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, bytes, { flag: 'wx' });
  aside.set(d, [...(aside.get(d) ?? []), to]);
}

/** Holds foreign changes to design.md in `dir` until the returned function is called. */
export function holdForeign(dir: string): () => void {
  const d = resolve(dir);
  holding.set(d, (holding.get(d) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (holding.get(d) ?? 1) - 1;
    if (n > 0) holding.set(d, n);
    else holding.delete(d);
  };
}

/** Records a move Specfit is about to make, of a file or a folder: each file is gone from `from`, and written at `to`. */
export function recordMove(from: string, to: string): void {
  const st = lstatSync(from, { throwIfNoEntry: false });
  if (st?.isDirectory()) {
    for (const e of readdirSync(from)) recordMove(join(from, e), join(to, e));
  } else if (st) {
    recordGone(from);
    if (st.isFile()) recordWrite(to, readFileSync(from));
  }
}

// When this process last wrote over a file whose content someone else had put there, and
// when that content had arrived. Once overwritten it leaves no other trace.
const overForeign = new Map<string, number>();

/** True when Specfit wrote over content that someone else had put into `path` at `since` (epoch ms) or later. */
export const foreignSince = (path: string, since: number) => (overForeign.get(resolve(path)) ?? -Infinity) >= since;

/** Notes content in `path` that Specfit is about to replace and did not write. */
function noteForeign(path: string): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  // ctime, not mtime: a writer cannot set it back.
  if (st?.isFile() && !storeWrote(path, sha(readFileSync(path)))) overForeign.set(resolve(path), st.ctimeMs);
}

/** The identity of the folder at `path`, which a folder made again under that name does not share; null when there is none. */
export function folderId(path: string): string | null {
  const st = statSync(path, { throwIfNoEntry: false });
  return st?.isDirectory() ? `${st.dev}:${st.ino}:${st.birthtimeMs}` : null;
}

/** Writes through a temp file and records the write, so an agent round does not take it for the agent's. */
export function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  // A fresh file: a tmp path planted as a symlink is removed, never followed.
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, 'wx');
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  noteForeign(path);
  recordWrite(path, text);
  renameSync(tmp, path);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Local time, minute precision: 2026-12-16T14:31. */
export const localMinute = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Every method is synchronous, so calls in one process never interleave; the set
// makes that explicit and guards against re-entrancy on the same dir.
const locked = new Set<string>();
function withLock<T>(dir: string, fn: () => T): T {
  if (locked.has(dir)) throw new Error(`design store busy: ${dir}`);
  locked.add(dir);
  try {
    return fn();
  } finally {
    locked.delete(dir);
  }
}

export class DesignStore {
  private readonly mdPath: string;
  private readonly histDir: string;
  private readonly histPath: string;

  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.mdPath = join(dir, 'design.md');
    this.histDir = join(dir, '.history');
    this.histPath = join(dir, 'history.json');
    withLock(dir, () => {
      if (!existsSync(this.histPath)) {
        mkdirSync(this.histDir, { recursive: true });
        const md = readFileSync(this.mdPath, 'utf8');
        atomicWrite(join(this.histDir, '1.md'), md);
        let n = maxCommentN(md);
        for (const f of readdirSync(this.histDir)) if (f.endsWith('.md')) n = Math.max(n, maxCommentN(readFileSync(join(this.histDir, f), 'utf8')));
        this.saveHist({ versions: [{ v: 1, at: this.now().toISOString(), note: 'initial' }], cursor: 0, nextV: 2, nextCommentN: n + 1 });
      }
    });
  }

  private loadHist(): HistoryFile {
    return JSON.parse(readFileSync(this.histPath, 'utf8')) as HistoryFile;
  }
  private saveHist(h: HistoryFile): void {
    atomicWrite(this.histPath, JSON.stringify(h, null, 2) + '\n');
  }
  private snap(v: number) {
    return join(this.histDir, `${v}.md`);
  }

  /** design.md as the store goes on from: the last version, while an agent turn holds a change Specfit did not write. */
  private text(h: HistoryFile): string {
    const md = readFileSync(this.mdPath, 'utf8');
    if (!holding.has(resolve(this.dir)) || storeWrote(this.mdPath, sha(md))) return md;
    const last = readFileSync(this.snap(h.versions[h.cursor]!.v), 'utf8');
    return sha(md) === sha(last) ? md : last;
  }

  /** Records a hand edit of design.md as its own version; not one held during an agent turn. */
  private sync(h: HistoryFile): HistoryFile {
    const md = this.text(h);
    const cur = h.versions[h.cursor]!;
    if (sha(md) === sha(readFileSync(this.snap(cur.v), 'utf8'))) return h;
    // The content is already on disk. Writing it back would replace the file under
    // an editor that is still writing it, and lose the rest of that write.
    return this.commit(h, md, 'manual edit', { onDisk: true });
  }

  private commit(h: HistoryFile, md: string, note: string, opts: { onDisk?: boolean } = {}): HistoryFile {
    // Crash order: snapshot first, then history.json, then design.md. history.json
    // never lists a missing snapshot, and a crash before design.md is written is
    // healed by the next sync() as a manual edit. Dropped redo entries leave the
    // list but keep their snapshot files, and their numbers are never reissued.
    const versions = h.versions.slice(0, h.cursor + 1);
    const v = Math.max(h.nextV ?? 0, ...h.versions.map(x => x.v + 1));
    atomicWrite(this.snap(v), md);
    versions.push({ v, at: this.now().toISOString(), note });
    const next = { ...h, versions, cursor: versions.length - 1, nextV: v + 1, nextCommentN: Math.max(h.nextCommentN ?? 1, maxCommentN(md) + 1) };
    this.saveHist(next);
    if (!opts.onDisk) {
      keepAside(this.dir, this.mdPath);
      atomicWrite(this.mdPath, md);
    }
    return next;
  }

  read(): { doc: DesignDoc; md: string; version: number; hash: string } {
    return withLock(this.dir, () => {
      const h = this.sync(this.loadHist());
      const md = this.text(h);
      return { doc: parseDoc(md), md, version: h.versions[h.cursor]!.v, hash: sha(md) };
    });
  }

  /** With `expectHash`, a design.md that changed since that read is recorded as a manual edit and StaleError is thrown. */
  writeMd(md: string, note: string, opts?: { expectHash?: string }): number {
    return withLock(this.dir, () => {
      const synced = this.sync(this.loadHist());
      const onDisk = sha(this.text(synced));
      if (opts?.expectHash !== undefined && opts.expectHash !== onDisk) throw new StaleError();
      const h = this.commit(synced, md, note);
      return h.versions[h.cursor]!.v;
    });
  }

  /** Reads the current doc inside the lock, applies `edit`, and writes it as one version. */
  private mutate(note: string | (() => string), edit: (doc: DesignDoc) => DesignDoc | void): void {
    withLock(this.dir, () => {
      const h = this.sync(this.loadHist());
      const doc = parseDoc(this.text(h));
      const out = edit(doc) ?? doc;
      this.commit(h, serializeDoc(out), typeof note === 'string' ? note : note());
    });
  }

  ensureIds(): string[] {
    return withLock(this.dir, () => {
      const h = this.sync(this.loadHist());
      const { doc, added } = assignIds(parseDoc(this.text(h)));
      if (added.length) this.commit(h, serializeDoc(doc), `ids ${added.length}`);
      return added;
    });
  }

  /** The number the next comment gets (`c<n>`): never one an earlier version used. */
  nextCommentNumber(): number {
    return withLock(this.dir, () => {
      const h = this.loadHist();
      return Math.max(h.nextCommentN ?? 1, maxCommentN(this.text(h)) + 1);
    });
  }

  history(): VersionEntry[] {
    return withLock(this.dir, () => this.loadHist().versions);
  }

  readVersion(v: number): string {
    return readFileSync(this.snap(v), 'utf8');
  }

  undo(): number | null {
    return withLock(this.dir, () => {
      const h = this.sync(this.loadHist());
      if (h.cursor === 0) return null;
      return this.moveTo(h, h.cursor - 1);
    });
  }

  redo(): number | null {
    return withLock(this.dir, () => {
      const h = this.sync(this.loadHist());
      if (h.cursor >= h.versions.length - 1) return null;
      return this.moveTo(h, h.cursor + 1);
    });
  }

  private moveTo(h: HistoryFile, cursor: number): number {
    const v = h.versions[cursor]!.v;
    keepAside(this.dir, this.mdPath);
    atomicWrite(this.mdPath, readFileSync(this.snap(v), 'utf8'));
    this.saveHist({ ...h, cursor });
    return v;
  }

  addComment(target: string[], text: string): Comment {
    return this.addComments([{ target, text }])[0]!;
  }

  /**
   * Adds several comments as one version: all of them, or none when it fails. `settled`: the open points
   * (src/points.ts) they decide, which go in the same version.
   */
  addComments(list: { target: string[]; text: string }[], settled: string[] = []): Comment[] {
    const made: Comment[] = [];
    this.mutate(() => (made.length ? `comment ${made.map(c => c.id).join(',')}` : `settle ${settled.join(',')}`), doc => {
      let n = (this.loadHist().nextCommentN ?? 1) - 1;
      for (const c of doc.comments) {
        const m = /^c(\d+)$/.exec(c.id);
        if (m) n = Math.max(n, Number(m[1]));
      }
      for (const { target, text } of list) {
        const c: Comment = { id: `c${++n}`, target: [...target], text, at: localMinute(this.now()), status: 'open' };
        made.push(c);
        doc = insertComment(doc, c);
      }
      return settled.reduce(removeComment, doc);
    });
    return made;
  }

  /** The new text is the person's word: it waits for no answer any more, so a "To confirm" in front and the agent's question go. */
  updateComment(id: string, text: string): void {
    this.mutate(`edit comment ${id}`, doc => {
      const said = text.replace(PENDING_RE, '') || text;
      let changed = false;
      for (const p of doc.parts) {
        if (p.type !== 'comment' || p.comment.id !== id || p.comment.text === text) continue;
        p.comment = { ...p.comment, text: said };
        changed = true;
      }
      return changed ? removeMarkers(doc, p => p.type === 'question' && p.question.for === id) : doc;
    });
  }

  deleteComment(id: string): void {
    this.mutate(`delete comment ${id}`, doc => removeComment(doc, id));
  }

  setStatus(ids: string[], status: CommentStatus): void {
    this.mutate(`status ${status} ${ids.join(',')}`, doc => {
      for (const p of doc.parts) if (p.type === 'comment' && ids.includes(p.comment.id)) p.comment = { ...p.comment, status };
    });
  }

  markHandoff(v: number): void {
    withLock(this.dir, () => {
      const h = this.loadHist();
      const e = h.versions.find(x => x.v === v);
      if (!e) throw new Error(`no version ${v}`);
      e.handoff = true;
      const handoffs = h.handoffs ?? h.versions.filter(x => x.handoff && x.v !== v).map(x => x.v);
      this.saveHist({ ...h, handoffs: [...handoffs.filter(x => x !== v), v] });
    });
  }

  /** The version last handed off, even when an undo and a new edit dropped it from the list. */
  lastHandoff(): number | null {
    return withLock(this.dir, () => {
      const h = this.loadHist();
      // history.json from before `handoffs`: the flags on the versions still listed.
      const hs = h.handoffs ?? h.versions.filter(e => e.handoff).map(e => e.v);
      return hs.length ? hs[hs.length - 1]! : null;
    });
  }
}

/** `doc` with `c`'s marker on its own line after its first target (or at the end when that target is gone). */
export function insertComment(doc: DesignDoc, c: Comment): DesignDoc {
  const part: Part = { type: 'comment', comment: c };
  const parts = [...doc.parts];
  const at = c.target.length ? insertionIndex(parts, c.target[0]!) : -1;
  if (at < 0) {
    const last = parts[parts.length - 1];
    const tail = last ? sourceEnd(last) : '\n';
    parts.push({ type: 'text', text: tail.endsWith('\n') || !last ? '' : '\n' }, part, { type: 'text', text: '\n' });
  } else {
    const prev = parts[at - 1]!;
    const src = sourceEnd(prev);
    const lead = src === '' || src.endsWith('\n') ? '' : '\n';
    parts.splice(at, 0, ...(lead ? [{ type: 'text', text: lead } as Part] : []), part, { type: 'text', text: '\n' });
  }
  return reparse({ ...doc, parts });
}

/** `doc` without comment `id`, the agent's question about it, and the lines they owned. */
export const removeComment = (doc: DesignDoc, id: string): DesignDoc =>
  removeMarkers(doc, p => (p.type === 'comment' && p.comment.id === id) || (p.type === 'question' && p.question.for === id));

function removeMarkers(doc: DesignDoc, which: (p: Part) => boolean): DesignDoc {
  const i = doc.parts.findIndex(which);
  if (i < 0) return doc;
  const parts = [...doc.parts];
  parts.splice(i, 1);
  // The marker owned its own line: drop that line's newline with it.
  const next = parts[i];
  const prev = parts[i - 1];
  const prevEnds = !prev || sourceEnd(prev) === '' || sourceEnd(prev).endsWith('\n');
  if (next?.type === 'text' && next.text.startsWith('\n') && prevEnds) parts[i] = { type: 'text', text: next.text.slice(1) };
  return removeMarkers(reparse({ ...doc, parts }), which);
}

/** Re-derives nodes/comments/questions from edited parts. */
const reparse = (doc: DesignDoc): DesignDoc => parseDoc(serializeDoc(doc));

function sourceEnd(p: Part): string {
  return serializeDoc({ title: '', nodes: [], comments: [], questions: [], parts: [p] });
}

/**
 * Index in `parts` at which a marker for `target` goes: right after the target's
 * paragraph/heading, or after its block's closing fence line. -1 if not found.
 */
function insertionIndex(parts: Part[], target: string): number {
  const m = /^(\w+):([^#]+)(?:#.*)?$/.exec(target);
  if (!m) return -1;
  const [, kind, blockId] = m;
  const elementId = target.split('#')[1];
  const i = parts.findIndex(p => {
    if (p.type !== 'node') return false;
    const n = p.node;
    return isBlock(n) ? n.kind === kind && n.id === blockId : kind === 'prose' && n.id === elementId;
  });
  if (i < 0) return -1;
  const node = (parts[i] as Extract<Part, { type: 'node' }>).node;
  if (!isBlock(node)) return i + 1;
  // The closing fence line is the head of the following text part: split after it.
  const next = parts[i + 1];
  if (next?.type !== 'text') return i + 1;
  const nl = next.text.indexOf('\n');
  if (nl < 0 || nl === next.text.length - 1) return i + 2;
  parts.splice(i + 1, 1, { type: 'text', text: next.text.slice(0, nl + 1) }, { type: 'text', text: next.text.slice(nl + 1) });
  return i + 2;
}
