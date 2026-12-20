// What an id may hold, for every parser: letters, marks and digits of any script, and `_ . : -`.
// Nothing invisible (a zero-width joiner included: it makes look-alike twins), and only the NFC form, so
// an id never has a twin that looks the same. Block, prose and marker ids reach the page's HTML
// attributes and selectors, so a quote, `<` or `>` is never one.

import { dropEnd } from '../text.ts';

export const SAFE_ID = /^(?!.*\p{Default_Ignorable_Code_Point})[\p{L}\p{N}\p{M}_.:-]+$/u;
/** An `@id` line's id, safe or not: isSafeId says which. */
export const ID_LINE = /^<!-- @id (\S+) -->[ \t]*$/u;

/** The longest id: one the importer makes is far shorter. Every page and pattern that reads an id reads all of it. */
export const MAX_ID = 200;

/** Whether `id` is a safe id. */
export const isSafeId = (id: string) => id.length <= MAX_ID && SAFE_ID.test(id) && id === id.normalize('NFC');

/** `id`'s start, short enough, with no half of a surrogate pair at its end. */
const cutId = (id: string) => (id.length <= MAX_ID - 20 ? id : id.slice(0, MAX_ID - 20).replace(/[\uD800-\uDBFF]$/, ''));

/** A safe id made from `id`: NFC, and anything else that may not be in one becomes `-`. */
export const safeIdFrom = (id: string, fallback: string) =>
  dropEnd(
    // Room is left for the `-2` a name taken already gets.
    cutId(
      id
        .normalize('NFC')
        .replace(/\p{Default_Ignorable_Code_Point}|[^\p{L}\p{N}\p{M}_.:-]/gu, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^-+/, ''),
    ),
    c => c === '-',
  ) || fallback;
