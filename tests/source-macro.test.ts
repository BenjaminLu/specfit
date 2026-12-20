import { expect, test } from 'bun:test';
import { FOOTER, sourceMacro, specfitSource } from '../src/source-macro.ts';

test('a source macro reads back to the same design', () => {
  const md = '# Coffee\n\n<b>x</b> & "q" \'s\' &lt;\n```openapi id=api\npaths: {}\n```\n';
  expect(specfitSource(sourceMacro('coffee-api', 7, md, 'en'))).toEqual({ name: 'coffee-api', version: 7, md });
});
test('the footer line alone marks a design, without its text', () => {
  expect(specfitSource(`<p>${FOOTER('coffee-api', 7)}</p>`)).toEqual({ name: 'coffee-api', version: 7, md: null });
});
test('a page with neither is a document', () => expect(specfitSource('<p>Specfit is great</p>')).toBeNull());
test('the summary says what it is', () => expect(sourceMacro('a', 3, 'x', 'zh')).toContain('<summary>Specfit source (design.md, version 3)</summary>'));

test("an exported design leaves the captain's comments out: open, applied, to confirm and the agent's questions; ids and References stay", async () => {
  const { exportSource } = await import('../src/source-macro.ts');
  const { parseDoc } = await import('../src/parse/doc.ts');
  const md = [
    '# Coffee',
    '',
    '<!-- @id p-goal -->',
    'Book a class.',
    '<!-- @sf-comment id=c1 target="prose:doc#p-goal" at=2026-12-16T10:00 status=open -->return 409<!-- /@sf-comment -->',
    '<!-- @sf-comment id=c2 target="prose:doc#p-goal" at=2026-12-16T10:01 status=applied -->done<!-- /@sf-comment -->',
    '<!-- @sf-comment id=c3 target="prose:doc#p-goal" at=2026-12-16T10:02 status=open -->To confirm: how many seats?<!-- /@sf-comment -->',
    '<!-- @sf-question id=q1 for=c1 target="prose:doc#p-goal" -->which code?<!-- /@sf-question -->',
    '',
    '<!-- specfit:references -->',
    '## References',
    '',
    '- PRD: [acme.atlassian.net/…/1/A](https://acme.atlassian.net/wiki/spaces/X/pages/1/A) · v3',
    '<!-- /specfit:references -->',
    '',
  ].join('\n');
  const got = specfitSource(exportSource('coffee', 4, parseDoc(md), 'en'))!;
  expect(got.version).toBe(4);
  expect(got.md).not.toContain('@sf-');
  expect(got.md).not.toContain('return 409');
  expect(got.md).toContain('<!-- @id p-goal -->\nBook a class.\n');
  expect(got.md).toContain('## References');
  expect(got.md).toContain('<!-- /specfit:references -->');
  expect(parseDoc(got.md!).comments).toEqual([]);
});

test('Markdown shown read-only drops marker comments: ids, comments, questions and the References markers', async () => {
  const { withoutMarkers } = await import('../src/parse/comments.ts');
  const md = '# D\n\n<!-- @id p-1 -->\nText.\n<!-- @sf-comment id=c1 target="prose:doc#p-1" at=x status=open -->note<!-- /@sf-comment -->\n\n<!-- specfit:references -->\n## References\n<!-- /specfit:references -->\n';
  expect(withoutMarkers(md)).toBe('# D\n\nText.\n\n## References\n');
});

test('marker-shaped lines inside fenced code are text, and stay', async () => {
  const { withoutMarkers } = await import('../src/parse/comments.ts');
  const code = '```md\n<!-- @id p-1 -->\n<!-- @sf-comment id=c1 target="x" at=x status=open -->kept<!-- /@sf-comment -->\n```';
  const md = `# D\n\n<!-- @id p-2 -->\nHow ids look:\n\n${code}\n\n~~~\n<!-- specfit:references -->\n~~~\n`;
  expect(withoutMarkers(md)).toBe(`# D\n\nHow ids look:\n\n${code}\n\n~~~\n<!-- specfit:references -->\n~~~\n`);
});

test("the page's bundle stays without the block parsers the export code could pull in", async () => {
  const r = await Bun.build({ entrypoints: [new URL('../ui/main.ts', import.meta.url).pathname], target: 'browser', minify: true });
  expect(r.success).toBe(true);
  expect(r.outputs[0]!.size).toBeLessThan(2 * 1024 * 1024);
});
