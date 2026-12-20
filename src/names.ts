// The names Specfit never takes in as the captain's files, whatever the folder: data and secrets, and hidden
// files and folders. Shared by the server (src/repo-read.ts, src/files.ts) and the page (ui/home.ts,
// ui/drop-files.ts), so it imports nothing.

/** Never copied, whatever the folder: data and secrets are not the schema. */
export const DENY = /seed|dump|backup|secret|credential|password|\.env/i;

/** Whether a part of the path is a dot-file or dot-folder (.DS_Store, .git/). */
export const hidden = (path: string) => path.split('/').some(s => s.startsWith('.'));
