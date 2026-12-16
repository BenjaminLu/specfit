// A Mermaid block's text without its `%% @id` lines. Its own module with no imports,
// so the page can use it without bundling the parsers.

const MERMAID_ID_LINE = /^[ \t]*%%[ \t]*@id[ \t]+\S+[ \t]*\r?\n/gm;

export const cleanMermaid = (raw: string) => raw.replace(MERMAID_ID_LINE, '');
