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
  const out: string[] = [];
  let last = 0;
  const cut = (at: number) => {
    let e = at;
    while (e > last && isBlank(s[e - 1]!)) e--;
    if (e === at) return;
    out.push(s.slice(last, e));
    last = at;
  };
  // Nearly always only \n ends a line; then there is no match to build for each.
  if (/[\r\u2028\u2029]/.test(s)) for (const m of s.matchAll(/[\n\r\u2028\u2029]/g)) cut(m.index);
  else for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) cut(i);
  cut(s.length);
  return last === 0 ? s : out.join('') + s.slice(last);
}
