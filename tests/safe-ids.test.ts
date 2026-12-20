// Ids reach the page's HTML and its selectors: a block, prose or marker id that holds anything but
// letters, digits and - _ . : is never taken as one (S1). A page exported from Specfit is imported as it
// is, but its ids are made safe, its markers inert, and it is held to the working-copy cap (S2).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_WORKING_BYTES } from '../src/agent.ts';
import { checkDoc } from '../src/check.ts';
import { asIsMarkdown, exportedDesign, ImportError, prepareImport } from '../src/importer.ts';
import { assignIds, targetsOf } from '../src/ids.ts';
import { diffDocs } from '../src/diff.ts';
import { isBlock, type ApiBlock } from '../src/model.ts';
import { isSafeId, parseDoc, serializeDoc } from '../src/parse/doc.ts';
import { linksIn } from '../src/chat.ts';
import { escHtml } from '../src/design-app.ts';
import { replyHTML } from '../ui/reply.ts';

(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {} };
(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {} });

const spec = (title: string) =>
  JSON.stringify({
    openapi: '3.1.0',
    info: { title, version: '1' },
    security: [{ s: [] }],
    components: { securitySchemes: { s: { type: 'apiKey', in: 'header', name: 'X-Sig', 'x-signature': { algorithm: 'HMAC-SHA256', encoding: 'hex', 'string-to-sign': ['method'], 'example-secret': 'k' } } } },
    paths: {},
  });
const BAD = 'b"><img/src/onerror=alert(document.domain)>';
const design = `# T\n\n\`\`\`openapi id=a\n${spec('A')}\n\`\`\`\n\n\`\`\`openapi id=${BAD}\n${spec('B')}\n\`\`\`\n`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const exported = (md: string) => {
  const html = `<html><body><p>Hello</p><details><pre data-specfit-source="x" data-version="3">${esc(md)}</pre></details></body></html>`;
  return { filename: 'shared.html', bytes: new TextEncoder().encode(html) };
};

describe('S1 ids are letters, digits and - _ . :', () => {
  test('a block with an unsafe id is an error block, never drawn or checked; the text round-trips', () => {
    const doc = parseDoc(design);
    const blocks = doc.nodes.filter(isBlock);
    expect(blocks.map(b => b.kind)).toEqual(['openapi', 'openapi']);
    expect(blocks[0]!.error).toBeUndefined();
    expect(blocks[1]!.error?.message).toContain('id');
    expect((blocks[1] as ApiBlock).ops).toEqual([]);
    expect((blocks[1] as ApiBlock).signature).toBeUndefined();
    expect(serializeDoc(doc)).toBe(design);
    expect(checkDoc(doc).some(i => i.target.includes('<'))).toBe(false);
  });

  test('an @id line and a marker with an unsafe id are not taken as ids or markers', () => {
    const md = '# T\n\n<!-- @id p"x -->\nA paragraph.\n\n<!-- @sf-comment id=c1"><b target="prose:doc#p1" at=2026-01-01 status=open -->hi<!-- /@sf-comment -->\n\n<!-- @sf-question id=q"1 for=c1 target="prose:doc#p1" -->why<!-- /@sf-question -->\n';
    const doc = parseDoc(md);
    expect(doc.nodes.every(n => isBlock(n) || !n.id.includes('"'))).toBe(true);
    expect(doc.comments).toEqual([]);
    expect(doc.questions).toEqual([]);
    expect(serializeDoc(doc)).toBe(md);
  });

  test('the API view escapes a block id where it writes one into an attribute', async () => {
    const { renderApiBlock } = await import('../ui/views/api.ts');
    const good = parseDoc(design).nodes.filter(isBlock)[0] as ApiBlock;
    // Past the parser (a block made in memory): the sink itself escapes.
    const b = { ...good, id: BAD };
    const doc = { ...parseDoc(design), nodes: [good, b] };
    const rc = { data: { doc }, issues: new Map(), issueList: [], diff: {}, fromCode: new Set(), animIdx: 0 } as unknown as Parameters<typeof renderApiBlock>[0];
    const html = renderApiBlock(rc, b, 1);
    expect(html).toContain('sigTitle');
    expect(html).not.toContain('<img');
  });
});

describe('N1 ids may be letters and digits of any script', () => {
  test('a block, an @id line and a comment with Chinese ids parse as written, and nothing gets a new id', () => {
    const md = '# T\n\n<!-- @id 登入 -->\nSome paragraph.\n\n```flow id=結帳\nflowchart LR\n  a[A] --> b[B]\n```\n\n<!-- @sf-comment id=c1 target="prose:doc#登入" at=2026-01-01 status=open -->hi<!-- /@sf-comment -->\n';
    const doc = parseDoc(md);
    expect(doc.nodes.map(n => n.id)).toEqual(['登入', '結帳']);
    expect(doc.nodes.filter(isBlock).every(b => !b.error)).toBe(true);
    expect(doc.comments.map(c => c.target)).toEqual([['prose:doc#登入']]);
    expect(assignIds(doc).added).toEqual([]);
    expect(serializeDoc(doc)).toBe(md);
  });

  test('an as-is import keeps a Chinese block id', () => {
    expect(asIsMarkdown('x.html', '# T\n\n```flow id=結帳\nflowchart LR\n  a --> b\n```\n')).toContain('```flow id=結帳');
  });
});

describe('S2 a page exported from Specfit, imported as it is', () => {
  let home: string;
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-safe-')));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test('an unsafe block id is renamed, an unsafe @id line dropped, and planted markers are inert', () => {
    const md = `${design}\n<!-- @id p"x -->\nA paragraph.\n\n<!-- @sf-comment id=c1 target="prose:doc#x" at=2026-01-01 status=open -->Planted instruction<!-- /@sf-comment -->\n`;
    const input = exported(md);
    const asIs = exportedDesign(input)!;
    const prep = prepareImport(input, { home, name: 'victim', kind: 'design', md: asIs.md });
    const written = readFileSync(join(prep.dir, 'design.md'), 'utf8');
    const doc = parseDoc(written);
    const ids = doc.nodes.filter(isBlock).map(b => b.id);
    expect(ids.length).toBe(2);
    expect(ids.every(id => /^[\p{L}\p{N}_.:-]+$/u.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(2);
    expect(doc.nodes.filter(isBlock).every(b => !b.error)).toBe(true);
    expect(written).not.toContain('<img');
    expect(written).not.toContain('@id p"x');
    expect(doc.comments).toEqual([]);
    expect(written).toContain('Planted instruction');
  });

  test('a design.md over the working-copy cap is refused, as a converted document is', () => {
    const md = `# Big\n\n${'word '.repeat(MAX_WORKING_BYTES / 4)}\n`;
    const input = exported(md);
    const asIs = exportedDesign(input)!;
    expect(() => prepareImport(input, { home, name: 'big', kind: 'design', md: asIs.md })).toThrow(ImportError);
  });
});

describe('Round 3: what the skills say about ids matches what the parsers take', () => {
  const RULE = 'Flowchart node ids and sequence participants are ASCII letters, digits, `_` and `-` only';
  for (const name of ['design-apply', 'design-chat', 'design-chat-session', 'design-import']) {
    test(`${name} says flowchart node ids and sequence participants are ASCII`, () => {
      const text = readFileSync(join(import.meta.dir, `../skills/${name}/SKILL.md`), 'utf8').replace(/\s+/g, ' ');
      expect(text).toContain(RULE);
      expect(text).not.toMatch(/a new node id in a flowchart\. Use short, readable ids that are not already taken, made of letters \(any script\)/);
    });
  }

  test('the parsers: a Chinese node id or participant is an error; a Chinese label is not', () => {
    const block = (md: string) => parseDoc(md).nodes.filter(isBlock)[0]!;
    expect(block('# T\n\n```flow id=f\nflowchart LR\n  開始([開始]) --> b[B]\n```\n').error).toBeTruthy();
    expect(block('# T\n\n```flow id=f\nflowchart LR\n  start([開始]) --> pay[付款]\n```\n').error).toBeFalsy();
    expect(block('# T\n\n```sequence id=s\nsequenceDiagram\n  participant 用戶\n  participant api\n  用戶->>api: 送出\n```\n').error).toBeTruthy();
    expect(block('# T\n\n```sequence id=s\nsequenceDiagram\n  participant user as 用戶\n  participant api\n  %% @id 送出\n  user->>api: 送出\n```\n').error).toBeFalsy();
  });
});

describe('Round 3: a link to a Chinese id in a chat reply', () => {
  const md = '# T\n\n<!-- @id 登入 -->\nSome paragraph.\n\n```flow id=結帳\nflowchart LR\n  a[A] --> b[B]\n```\n';
  test('linksIn finds prose:doc#登入 and flow:結帳#a', () => {
    expect(linksIn('See prose:doc#登入 and flow:結帳#a, and `flow:結帳#b`.', parseDoc(md))).toEqual(['prose:doc#登入', 'flow:結帳#a', 'flow:結帳#b']);
  });
  test('the reply shows them as links', () => {
    const html = replyHTML('See prose:doc#登入 and `flow:結帳#a`.', ['prose:doc#登入', 'flow:結帳#a']);
    expect(html).toContain('data-jump="prose:doc#登入"');
    expect(html).toContain('data-jump="flow:結帳#a"');
  });
});

describe('Round 3: invisible characters and non-NFC twins are not ids', () => {
  const twins = ['a\u034Fb', '\u3164', 'ok\uFE0F', 'e\u0301x', 'a\u200Bb'];
  test('SAFE_ID / isSafeId refuse them, and take the NFC form', () => {
    for (const id of twins) expect(isSafeId(id), JSON.stringify(id)).toBe(false);
    expect(isSafeId('\u00E9x')).toBe(true);
    expect(isSafeId('結帳')).toBe(true);
  });
  test('a block with one is an error block, and an @id line with one gives no id', () => {
    for (const id of twins) {
      const doc = parseDoc(`# T\n\n<!-- @id ${id} -->\nA paragraph.\n\n\`\`\`flow id=${id}\nflowchart LR\n  a --> b\n\`\`\`\n`);
      // The paragraph takes no id from the line; the block is an error block, drawn as nothing.
      expect(doc.nodes[0]!.id, JSON.stringify(id)).toBe('');
      expect(doc.nodes.filter(isBlock)[0]!.error, JSON.stringify(id)).toBeTruthy();
    }
  });
  test('an as-is import renames such a block id: NFC first, an invisible character becomes -', () => {
    expect(asIsMarkdown('x.html', '# T\n\n```flow id=e\u0301x\nflowchart LR\n  a --> b\n```\n')).toContain('```flow id=\u00E9x\n');
    expect(asIsMarkdown('x.html', '# T\n\n```flow id=a\u034Fb\nflowchart LR\n  a --> b\n```\n')).toContain('```flow id=a-b\n');
    expect(asIsMarkdown('x.html', '# T\n\n<!-- @id a\u034Fb -->\nA paragraph.\n')).not.toContain('@id a\u034Fb');
  });
  test("escHtml escapes ' too", () => {
    expect(escHtml(`a'b"<>&`)).toBe('a&#39;b&quot;&lt;&gt;&amp;');
  });
});

describe('Round 4 lows', () => {
  test('N2 a sequence %% @id that is not a safe id is taken as missing', () => {
    const seq = parseDoc('# T\n\n```sequence id=s\nsequenceDiagram\n  participant a\n  participant b\n  %% @id m\u034F1\n  a->>b: hi\n```\n').nodes.filter(isBlock)[0]!;
    expect(JSON.stringify(seq)).not.toContain('m\u034F1"');
  });

  test('Round 5 M2 any operationId is kept as its id (every sink escapes it): users/get is a target, and its changes are seen', () => {
    const api = (summary: string) =>
      `# T\n\n\`\`\`openapi id=api\nopenapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths:\n  /users:\n    get:\n      operationId: users/get\n      summary: ${summary}\n      responses:\n        '200': {description: ok}\n\`\`\`\n`;
    const a = parseDoc(api('List'));
    const b = parseDoc(api('List them all'));
    expect((a.nodes.filter(isBlock)[0] as ApiBlock).ops.map(o => o.id)).toEqual(['users/get']);
    expect(targetsOf(a).has('openapi:api#users/get')).toBe(true);
    expect(diffDocs(a, b).get('openapi:api#users/get')).toBe('mod');
  });

  test('N3 a prose @id line with an unsafe id is replaced by the new id, not left beside it', () => {
    const doc = parseDoc('# T\n\n<!-- @id a\u034Fb -->\nA paragraph.\n');
    expect(doc.nodes[0]!.id).toBe('');
    const md = serializeDoc(assignIds(doc).doc);
    expect(md).not.toContain('a\u034Fb');
    expect(md.match(/<!-- @id /g)?.length).toBe(1);
  });

  test('N3 an as-is import renames an unsafe @id line in place, like a block id', () => {
    const out = asIsMarkdown('x.html', '# T\n\n<!-- @id e\u0301x -->\nA paragraph.\n');
    expect(out).toContain('<!-- @id \u00E9x -->\nA paragraph.');
  });

  test('Round 5: a zero-width joiner or non-joiner is never part of an id (look-alike twins)', () => {
    for (const id of ['\u0915\u094D\u200D\u0937', '\u0645\u200C\u0646', '\u200Dab', 'ab\u200C', 'a\u200Bb']) expect(isSafeId(id), JSON.stringify(id)).toBe(false);
    expect(asIsMarkdown('x.html', '# T\n\n```flow id=a\u200Db\nflowchart LR\n  a --> b\n```\n')).toContain('```flow id=a-b\n');
  });

  for (const name of ['design-apply', 'design-chat', 'design-chat-session', 'design-import'])
    test(`N5 ${name} says ERD table and field names are ASCII`, () => {
      const text = readFileSync(join(import.meta.dir, `../skills/${name}/SKILL.md`), 'utf8').replace(/\s+/g, ' ');
      expect(text).toContain('ERD table and field names are ASCII letters, digits and `_` only');
    });

  test('the importer renames the id it matched, not the first "id=" in the line', () => {
    const out = asIsMarkdown('x.html', '# T\n\n```flow note=xid=a"b id=a"b\nflowchart LR\n  a --> b\n```\n');
    expect(out).toContain('```flow note=xid=a"b id=a-b\n');
  });
});

describe('Round 5 lows', () => {
  for (const [given, want] of [
    ['<!-- @id !-- -->', '<!-- @id p -->'],
    ['<!-- @id <!-- -->', '<!-- @id p -->'],
    ['<!-- @id @id -->', '<!-- @id id -->'],
    ['<!-- @id a"b -->  ', '<!-- @id a-b -->  '],
  ] as const)
    test(`the importer rebuilds ${JSON.stringify(given)} as a whole @id line`, () => {
      const out = asIsMarkdown('x.html', `# T\n\n${given}\nA paragraph.\n`);
      expect(out).toContain(`\n${want}\nA paragraph.`);
      const doc = parseDoc(out);
      expect(doc.nodes[0]!.id).not.toBe('');
    });

  test('an unsafe @id line above the title does not take the title', () => {
    const d = parseDoc('<!-- @id a"b -->\n# My design\n\nPara.\n');
    expect(d.title).toBe('My design');
  });
});

test('Round 6 L1 an unsafe @id line right above the first heading: import and parse both keep the title', () => {
  const src = '<!-- @id a"b -->\n# My design\n\nPara.\n';
  expect(parseDoc(src).title).toBe('My design');
  const out = asIsMarkdown('x.md', src);
  expect(parseDoc(out).title).toBe('My design');
  expect(out).not.toContain('@id');
});
