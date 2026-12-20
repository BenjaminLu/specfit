// What the file tree and the home page's Import form share for adding files: the walk of a drop (a
// folder keeps its structure, hidden entries stay behind) and the words for a refusal.

import { hidden as dotted } from '../src/names.ts';
import { T } from './i18n.ts';

/** The page refuses a file over this itself: the server would refuse the request whole. */
export const MAX_BYTES = 20 * 1024 * 1024;

/** A refusal in the page's language: the server's code, its English reason when the code is new. */
export function reason(r: { why: string; code?: string }): string {
  const say: Record<string, string> = {
    path: T('the path cannot be used', '路徑不能用'),
    size: T('larger than 20 MB', '大於 20 MB'),
    secret: T('its name looks like data or a secret', '檔名看起來像資料或機密'),
    hidden: T('a hidden file or folder (its name starts with ".")', '隱藏檔或隱藏資料夾（名稱以「.」開頭）'),
    link: T('a link is in its path', '路徑裡有連結'),
    case: T('a name differing only in case is there', '已經有只差大小寫的同名檔案'),
    exists: T('a file of that name is there already', '已經有同名檔案'),
    folder: T('a folder of that name is there', '那裡是同名的資料夾'),
    file: T('a file is where a folder would go', '資料夾的位置上是一個檔案'),
    write: T('it could not be written', '寫不進去'),
    busy: T('the agent is working; add it when it is done', 'agent 正在處理，等它結束再加'),
  };
  return (r.code && say[r.code]) || r.why;
}

/** The files of a drop, with their paths: a folder is walked and keeps its structure. */
export async function dropped(dt: DataTransfer): Promise<{ path: string; file: File }[]> {
  // Entries must be taken while the drop event runs.
  const entries = [...dt.items].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry?.() ?? null);
  // Hidden folders, and hidden files in a folder (.DS_Store, a .git/ tree), stay behind; a hidden file dropped by itself goes, and the server says why not.
  const hidden = (path: string) => path.includes('/') && dotted(path);
  if (!entries.length || entries.some(e => !e))
    return [...dt.files].map(f => ({ path: f.webkitRelativePath || f.name, file: f })).filter(x => !hidden(x.path));
  const out: { path: string; file: File }[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.name.startsWith('.') && (e.isDirectory || hidden(e.fullPath.replace(/^\/+/, '')))) return;
    if (e.isFile) {
      const file = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej));
      out.push({ path: e.fullPath.replace(/^\/+/, ''), file });
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const x of batch) await walk(x);
      }
    }
  };
  for (const e of entries) await walk(e!);
  return out;
}
