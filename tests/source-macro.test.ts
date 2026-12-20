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
