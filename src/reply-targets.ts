// Targets in a reply, for the server (which records them) and the page (which links them). A target
// starts with its kind and a colon, which are ASCII, so a start is found by that prefix alone, after
// anything but an ASCII letter, digit, `_` or `-`: "請看flow:checkout#pay這一步" holds one. Where it ends
// is not guessed: the longest known target that starts there is taken, and the rest is plain text.
// The reply is the agent's and may be anything; each start costs at most MAX_TARGET steps.

/** The longest target looked for. */
export const MAX_TARGET = 256;

/** Where a target may start: its kind, after no ASCII word character. */
export const TARGET_START = /(?<![A-Za-z0-9_-])(?:prose|flow|sequence|erd|openapi|redis|scenario):/g;

/**
 * Whether an id can end at `i`: the text ends, or goes on with neither an ASCII word character nor
 * `- . : @ >` and then one, so "#payConfirm", "#p-12" and "#done-v2" are not "#pay", "#p-1" and "#done",
 * while "#pay." and "#pay這" are.
 */
const endsAt = (text: string, i: number) => !/^(?:[A-Za-z0-9_]|[-.:@>][A-Za-z0-9_])/.test(text.slice(i, i + 2));

type Trie = { end: boolean; next: Map<string, Trie> };

/** Finds known targets in text. */
export function targetFinder(known: Iterable<string>): (text: string, at: number) => string | null {
  const root: Trie = { end: false, next: new Map() };
  for (const t of known) {
    if (t.length > MAX_TARGET) continue;
    let n = root;
    for (const c of t) {
      let k = n.next.get(c);
      if (!k) n.next.set(c, (k = { end: false, next: new Map() }));
      n = k;
    }
    n.end = true;
  }
  /** The longest known target that starts at `at` in `text`, or null. */
  return (text, at) => {
    let n: Trie | undefined = root;
    let best = -1;
    let i = at;
    while (n && i < text.length && i - at < MAX_TARGET) {
      const cp = text.codePointAt(i)!;
      const c = String.fromCodePoint(cp);
      n = n.next.get(c);
      i += c.length;
      if (n?.end && endsAt(text, i)) best = i;
    }
    return best < 0 ? null : text.slice(at, best);
  };
}

/** The known targets in `text`, in the order they first appear. */
export function targetsIn(text: string, known: Iterable<string>): string[] {
  const find = targetFinder(known);
  const out = new Set<string>();
  for (const m of text.matchAll(TARGET_START)) {
    const t = find(text, m.index);
    if (t) out.add(t);
  }
  return [...out];
}
