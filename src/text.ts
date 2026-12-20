// Trimming by hand. A pattern anchored only at its end, such as /\n+$/ or /\s+$/, is tried from every
// position of the text and runs along each run it meets: on a long run that does not reach the end it
// takes time in the square of its length. These walk the text once.

/** `s` without the characters at its end that `drop` takes. */
export function dropEnd(s: string, drop: (c: string) => boolean): string {
  let e = s.length;
  while (e > 0 && drop(s[e - 1]!)) e--;
  return e === s.length ? s : s.slice(0, e);
}

/** `s` without the characters at its start that `drop` takes. */
export function dropStart(s: string, drop: (c: string) => boolean): string {
  let b = 0;
  while (b < s.length && drop(s[b]!)) b++;
  return b === 0 ? s : s.slice(b);
}

export const isNewline = (c: string) => c === '\n';
export const isBlank = (c: string) => c === ' ' || c === '\t';

/** `s` without the spaces and tabs before each line end, where any of \n \r \u2028 \u2029 ends a line (as `$` does with the m flag). */
export function dropLineEndBlanks(s: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i <= s.length; i++) {
    const c = s[i];
    if (i < s.length && c !== '\n' && c !== '\r' && c !== '\u2028' && c !== '\u2029') continue;
    out += dropEnd(s.slice(from, i), isBlank) + (c ?? '');
    from = i + 1;
  }
  return out;
}
