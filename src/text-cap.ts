// The longest agent text Specfit keeps or shows: an agent's reply, a discussion's say. Past it the
// text is cut, and says so. The agent's text is not to be trusted, and every page that shows it reads it.

/** The longest agent text kept. */
export const MAX_REPLY_CHARS = 64 * 1024;
/** The most links one chat line keeps. */
export const MAX_LINKS = 500;

/** `t`, cut to MAX_REPLY_CHARS with a visible note. */
export const capText = (t: string) => (t.length > MAX_REPLY_CHARS ? `${t.slice(0, MAX_REPLY_CHARS)}…(cut)` : t);
