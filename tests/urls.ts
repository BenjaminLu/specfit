// The address of a server opened on one design is `http://127.0.0.1:<port>/d/<name>/`.

/** A path of that design (`/api/doc`). */
export const at = (url: string, path: string) => url.replace(/\/$/, '') + path;
/** The origin its page sends with a write. */
export const originOf = (url: string) => new URL(url).origin;
