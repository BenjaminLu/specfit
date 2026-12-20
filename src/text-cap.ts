// The longest agent text Specfit keeps or shows: an agent's reply, a discussion's say. Past it the
// text is cut, and says so. The agent's text is not to be trusted, and every page that shows it reads it.

/** The longest agent text kept. */
export const MAX_REPLY_CHARS = 64 * 1024;
/** The most links one chat line keeps. */
export const MAX_LINKS = 500;

/** `t`, cut to MAX_REPLY_CHARS with a visible note. */
export const capText = (t: string) => cut(t, MAX_REPLY_CHARS);

/** The longest error detail kept: it may end with what an agent wrote. */
export const MAX_DETAIL = 4096;
/** An error's detail, cut to MAX_DETAIL. */
export const capDetail = (t: string) => cut(t, MAX_DETAIL);

/** The longest text of the person's own kept: far larger, only so a log cannot fill memory. */
export const MAX_OWN_CHARS = 1024 * 1024;

/** `t` cut to `max` with a visible note, never between the two halves of a surrogate pair. */
export function cut(t: string, max: number): string {
  if (t.length <= max) return t;
  const at = /[\uD800-\uDBFF]/.test(t[max - 1]!) ? max - 1 : max;
  return `${t.slice(0, at)}…(cut)`;
}
