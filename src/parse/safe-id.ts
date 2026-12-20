// What an id may hold, for every parser: letters, marks and digits of any script, `_ . : -`, and a
// zero-width joiner or non-joiner between two letters (some scripts spell words with them). Nothing
// else invisible, and only the NFC form, so an id never has a twin that looks the same. Block, prose
// and marker ids reach the page's HTML attributes and selectors, so a quote, `<` or `>` is never one.

const ID_CHAR = String.raw`[\p{L}\p{N}\p{M}_.:\-\u200C\u200D]`;
export const SAFE_ID = new RegExp(
  String.raw`^(?!.*(?![\u200C\u200D])\p{Default_Ignorable_Code_Point})(?!.*(?<![\p{L}\p{M}])[\u200C\u200D])(?!.*[\u200C\u200D](?![\p{L}\p{M}]))${ID_CHAR}+$`,
  'u',
);
/** An `@id` line's id, safe or not: isSafeId says which. */
export const ID_LINE = /^<!-- @id (\S+) -->[ \t]*$/u;

/** Whether `id` is a safe id. */
export const isSafeId = (id: string) => SAFE_ID.test(id) && id === id.normalize('NFC');

/** A safe id made from `id`: NFC, and anything else that may not be in one becomes `-`. */
export const safeIdFrom = (id: string, fallback: string) =>
  id
    .normalize('NFC')
    .replace(/[\u200C\u200D](?![\p{L}\p{M}])|(?<![\p{L}\p{M}])[\u200C\u200D]/gu, '-')
    .replace(/(?![\u200C\u200D])\p{Default_Ignorable_Code_Point}|[^\p{L}\p{N}\p{M}_.:\-\u200C\u200D]/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '') || fallback;
