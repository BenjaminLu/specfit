// Markdown headings read in one pass. A line of text written by someone else (an agent, an imported
// page) is never matched against a pattern that backtracks along it: `/(.*?)[ \t]*$/` over a long run
// of spaces takes time in the square of its length.

const TERMINATOR = /[\n\r\u2028\u2029]/;
const isBlank = (c: string | undefined) => c === ' ' || c === '\t';

/** Leading `#`s, 1 to 6, and where they end; null with none or more than six. */
function hashes(line: string): number | null {
  let d = 0;
  while (line[d] === '#') d++;
  return d >= 1 && d <= 6 ? d : null;
}

/** `t` without the trailing characters `drop` says to drop. */
function trimEnd(t: string, drop: (c: string) => boolean): string {
  let e = t.length;
  while (e > 0 && drop(t[e - 1]!)) e--;
  return t.slice(0, e);
}

/**
 * An ATX heading as design.md is parsed, the same as
 * /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/: its level and text, or null.
 */
export function atxHeading(line: string): { depth: number; text: string } | null {
  const d = hashes(line);
  if (d === null) return null;
  const rest = line.slice(d);
  if (rest !== '' && !isBlank(rest[0])) return null;
  if (TERMINATOR.test(rest)) return null;
  let s = 0;
  while (isBlank(rest[s])) s++;
  let t = trimEnd(rest.slice(s), isBlank);
  // A closing run of #s after a blank (a text of #s alone is the text).
  let k = 0;
  while (k < t.length && t[t.length - 1 - k] === '#') k++;
  if (k > 0 && k < t.length && isBlank(t[t.length - 1 - k])) t = trimEnd(t.slice(0, t.length - k), isBlank);
  return { depth: d, text: t };
}

/**
 * A heading as the pages read one, the same as /^(#{1,6})\s+(.*?)\s*#*\s*$/: its marks and text, or
 * null. Any trailing #s go, with or without a blank before them.
 */
export function looseHeading(line: string): { marks: string; text: string } | null {
  const d = hashes(line);
  if (d === null) return null;
  const rest = line.slice(d);
  if (!/^\s/.test(rest)) return null;
  const ws = (c: string) => /\s/.test(c);
  let s = 0;
  while (s < rest.length && ws(rest[s]!)) s++;
  let t = trimEnd(rest.slice(s), ws);
  t = trimEnd(trimEnd(t, c => c === '#'), ws);
  if (TERMINATOR.test(t)) return null;
  return { marks: line.slice(0, d), text: t };
}
