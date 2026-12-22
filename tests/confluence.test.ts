// `specfit import <Confluence page address>` (src/confluence.ts). `fetch` is replaced here:
// no test reaches a site, and no real page is in this file. Chrome is a `claude` written by the test.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PART_CHARS, pageHtml, parsePageUrl, readPage, readPageVersion } from '../src/confluence.ts';
import { FOOTER, sourceMacro } from '../src/source-macro.ts';
import { htmlToMarkdown, toMarkdown } from '../src/importer.ts';
import { plainTitle } from '../src/model.ts';

const site = 'https://acme.atlassian.net';
const ref = { site, kind: 'pages' as const, id: '123' };
const HOLE = "<div>We don't have a way to export this macro.</div>";
const macro = (title: string, body?: string) => ({ type: 'extension', attrs: { extensionType: 'com.atlassian.ecosystem', parameters: { extensionTitle: title, guestParams: { body } } } });
const adf = (...content: object[]) => JSON.stringify({ type: 'doc', content });
const md = (p: ReturnType<typeof pageHtml>) => toMarkdown(p.input.filename, p.input.bytes);

const realFetch = globalThis.fetch;
const realPath = process.env.PATH;
let home: string;
let calls: { url: string; auth: string | null; redirect?: string }[];
const answer = (f: (url: URL, auth: string | null) => Response) => {
  globalThis.fetch = (async (u: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization');
    calls.push({ url: u, auth, redirect: init.redirect });
    return f(new URL(u), auth);
  }) as unknown as typeof fetch;
};
const body = (format: string, value: string, title = 'Booking') => Response.json({ id: '123', title, body: { [format]: { value } } });

beforeEach(() => {
  calls = [];
  home = mkdtempSync(join(tmpdir(), 'specfit-confluence-'));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.PATH = realPath;
  rmSync(home, { recursive: true, force: true });
});

describe('the address', () => {
  test.each([
    ['/wiki/spaces/ENG/pages/123/Some+Title', 'pages', '123'],
    ['/wiki/spaces/~97/pages/123', 'pages', '123'],
    ['/wiki/spaces/ENG/pages/edit-v2/123?draftShareId=x', 'pages', '123'],
    ['/wiki/spaces/ENG/blog/2026/01/02/123/Post', 'blogposts', '123'],
    ['/wiki/pages/viewpage.action?pageId=123', 'pages', '123'],
    ['/wiki/x/Fc1bBw', 'pages', '123456789'],
  ])('%s', (path, kind, id) => {
    expect(parsePageUrl(site + path)).toEqual({ site, kind: kind as 'pages', id });
  });

  test.each(['http://acme.atlassian.net/wiki/spaces/A/pages/1', 'https://acme.atlassian.net.evil.test/wiki/spaces/A/pages/1', 'https://wiki.acme.test/wiki/spaces/A/pages/1', `${site}/wiki/spaces/ENG/overview`, `${site}/browse/ENG-1`])('refuses %s', u => {
    expect(() => parsePageUrl(u)).toThrow(/Confluence/);
  });
});

describe('the page as Markdown', () => {
  test('title, code as fences, pictures named, links absolute', () => {
    const p = pageHtml(
      ref,
      'A < B',
      '<p><a href="/wiki/x/1">other</a> says href="/kept"</p>' +
        '<pre class="syntaxhighlighter-pre" data-syntaxhighlighter-params="brush: java; gutter: false">{\n  "a_b": [1]\n}</pre>' +
        '<img class="confluence-embedded-image" src="/wiki/download/attachments/1/big%20picture.png?api=v2&amp;x=1">' +
        '<img class="expand-control-image" src="/wiki/arrow.png"><img class="emoticon" data-emoji-fallback="✅" alt="(tick)" src="/e.png">',
      null,
    );
    const text = md(p);
    expect(text).toStartWith('# A < B\n');
    expect(text).toContain(`[other](${site}/wiki/x/1) says href="/kept"`);
    expect(text).toContain('```java\n{\n  "a_b": [1]\n}\n```');
    expect(text).toContain(`![Not imported: big picture.png](${site}/wiki/download/attachments/1/big%20picture.png?api=v2&x=1)`);
    expect(text).not.toContain('arrow');
    expect(text).toContain('✅');
    expect(p.images).toBe(1);
  });

  test("an HTML macro's own HTML stands where the macro stood, in base64 or not", () => {
    const html = '<!doctype html><html><head><title>t</title><style>p{}</style><script>bad()</script></head><body><h2>Inside</h2><pre class="mermaid">flowchart LR\n  A --&gt; B["x&lt;br/&gt;y"]</pre></body></html>';
    for (const given of [html, Buffer.from(html).toString('base64')]) {
      const p = pageHtml(ref, 'T', `<p>before</p>${HOLE}<p>after</p>`, adf(macro('HTML', given)));
      expect(md(p)).toBe('# T\n\nbefore\n\n## Inside\n\n```mermaid\nflowchart LR\n  A --> B["x<br/>y"]\n```\n\nafter\n');
      expect(p.macros).toEqual([]);
    }
  });

  test('a macro with no HTML is named in place', () => {
    const p = pageHtml(ref, 'T', `${HOLE}<p>after</p>`, adf(macro('Roadmap')));
    expect(md(p)).toContain('*Not imported from Confluence: Roadmap*\n\nafter');
    expect(p.macros).toEqual(['Roadmap']);
  });

  test('when the holes and the macros do not match up, nothing found is lost', () => {
    const p = pageHtml(ref, 'T', `${HOLE}<p>after</p>`, adf(macro('One', '<p>first</p>'), macro('Two', '<p>second</p>')));
    expect(md(p)).toContain('after\n\nfirst\n\nsecond');
    expect(p.macros).toEqual(['a macro']);
  });

  test('a bare pre holding backticks gets a longer fence; one in a table cell stays in its row', () => {
    expect(htmlToMarkdown('<pre>a\n```\nb</pre>')).toBe('````\na\n```\nb\n````\n');
    expect(htmlToMarkdown('<table><tr><th>h</th></tr><tr><td><pre class="mermaid">a\nb</pre></td></tr></table>')).toBe('| h |\n| --- |\n| ``` a b ``` |\n');
  });
});

const address = `${site}/wiki/spaces/A/pages/123/T`;
const quiet = () => {};
const NO_PAGE = { errors: [{ status: 404 }] };
/** A `claude` that answers each form of the page with `texts[form]`, then stays, as the real one does while its model thinks. */
function fakeChrome(texts: Record<string, string | string[]>): void {
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  rmSync(join(home, 'ran'), { force: true });
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const input = await Bun.stdin.text();
const { appendFileSync } = await import('node:fs');
appendFileSync(${JSON.stringify(join(home, 'ran'))}, JSON.stringify({ argv: process.argv.slice(2), input, cwd: process.cwd(), cwdFiles: (await import('node:fs')).readdirSync(process.cwd()) }) + '\\n');
const form = (/body-format=(\\w+)/.exec(input) || [0, 'none'])[1];
const from = Number(/t\\.slice\\((\\d+), (\\d+)\\)/.exec(input)[1]);
const to = Number(/t\\.slice\\((\\d+), (\\d+)\\)/.exec(input)[2]);
const result = text => console.log(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: '[navigate] ok' }, { type: 'text', text: '[javascript_tool] ok' }, { type: 'text', text }] }] } }));
let text = ${JSON.stringify(texts)}[form];
if (Array.isArray(text)) text = text[Math.floor(from / (to - from))] ?? text.at(-1);
const head = '[get_page_text] Title: t\\nURL: u\\nSource element: <body>\\n---\\n';
// as the page's script does: its text, cut to this part, between markers carrying its whole length
if (text.startsWith(head) && !text.includes('[cut off here')) { const t = text.slice(head.length); text = head + '<<<SPECFIT ' + t.length + '>>>' + t.slice(from, to) + '<<<SPECFIT END>>>'; }
result(text);
await Bun.sleep(1500);
appendFileSync(${JSON.stringify(join(home, 'went-on'))}, 'x');
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}:${realPath}`;
}
const shown = (json: unknown) => `[get_page_text] Title: t\nURL: u\nSource element: <body>\n---\n${typeof json === 'string' ? json : JSON.stringify(json, null, 1)}`;
const ran = () => readFileSync(join(home, 'ran'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { argv: string[]; input: string; cwd: string; cwdFiles: string[] });
const why = async () => ((await readPage(address, quiet).catch(e => e)) as Error).message;

describe('reading it', () => {
  test('a public page is read directly, and Chrome is left alone', async () => {
    fakeChrome({});
    answer(() => body('export_view', '<p>hi</p>'));
    expect(md(await readPage(address, quiet))).toBe('# Booking\n\nhi\n');
    expect(calls).toEqual([{ url: `${site}/wiki/api/v2/pages/123?body-format=export_view`, auth: null, redirect: 'manual' }]);
    expect(existsSync(join(home, 'ran'))).toBe(false);
  });

  test('a page read carries its Confluence version', async () => {
    answer(() => Response.json({ id: '123', title: 'B', version: { number: 14 }, body: { export_view: { value: '<p>x</p>' } } }));
    const page = await readPage(address, quiet);
    expect(page.version).toBe(14);
    expect(page.design).toBeNull();
    answer(() => body('export_view', '<p>x</p>'));
    expect((await readPage(address, quiet)).version).toBeNull();
  });

  const DESIGN = '# Coffee\n\n<b>x</b> & "q"\n';
  test('a page with a source macro is a Specfit design', async () => {
    answer((url) =>
      url.searchParams.get('body-format') === 'export_view'
        ? body('export_view', `<p>doc</p>${HOLE}`)
        : body('atlas_doc_format', adf(macro('HTML', Buffer.from(sourceMacro('coffee-api', 7, DESIGN, 'en')).toString('base64')))),
    );
    expect((await readPage(address, quiet)).design).toEqual({ name: 'coffee-api', version: 7, md: DESIGN });
  });

  test('a page with only the footer line is a Specfit design without its text', async () => {
    answer(() => body('export_view', `<p>${FOOTER('coffee-api', 7)}</p>`));
    expect((await readPage(address, quiet)).design).toEqual({ name: 'coffee-api', version: 7, md: null });
  });

  test('readPageVersion asks for no body', async () => {
    answer(() => Response.json({ id: '123', title: 'B', version: { number: 16 } }));
    expect(await readPageVersion(address, quiet)).toBe(16);
    expect(calls.map(c => c.url)).toEqual([`${site}/wiki/api/v2/pages/123`]);
  });

  test('readPageVersion goes through Chrome for a private page', async () => {
    answer(() => new Response('{}', { status: 404 }));
    fakeChrome({ none: shown({ id: '123', title: 'P', version: { number: 21 } }) });
    expect(await readPageVersion(address, quiet)).toBe(21);
    expect(ran()[0]!.input).toContain(`${site}/wiki/api/v2/pages/123 ;`);
  });

  test.each([401, 403, 404, 302])('after %d, it is read in Chrome, macros too, and claude is ended at the answer', async status => {
    fakeChrome({
      export_view: shown({ id: '123', title: 'Private', body: { export_view: { value: `<p>前 "q"\n---\n</p>${HOLE}` } } }),
      atlas_doc_format: shown({ id: '123', title: 'Private', body: { atlas_doc_format: { value: adf(macro('M', '<p>inside</p>')) } } }),
    });
    answer(() => new Response('{}', { status, headers: { location: 'https://evil.test/' } }));
    const text = md(await readPage(address, quiet));
    expect(text).toContain('前 "q"');
    expect(text).toContain('inside');
    expect(calls).toHaveLength(1);
    const [first] = ran();
    expect(first!.input).toContain(`${site}/wiki/api/v2/pages/123?body-format=export_view ;`);
    expect(first!.argv).toContain('--chrome');
    // In an empty folder of its own, not the shared temp dir, which is gone once it is done.
    expect(first!.cwd).not.toBe(realpathSync(tmpdir()));
    expect(first!.cwd).toContain('specfit-chrome-');
    expect(first!.cwdFiles).toEqual([]);
    expect(existsSync(first!.cwd)).toBe(false);
    expect(first!.argv.at(-1)).not.toMatch(/form_input|computer|find|read_page/);
    expect(first!.input).toMatch(/One browser_batch call .* exactly four actions: navigate .* ; javascript_tool .* ; get_page_text .* ; tabs_close_mcp\./);
    await Bun.sleep(1800);
    expect(existsSync(join(home, 'went-on'))).toBe(false);
  });

  test('a long page is read in parts, each by its own claude, and put back together', async () => {
    const long = `<p>${'長'.repeat(PART_CHARS)}</p><p>end</p>`;
    fakeChrome({ export_view: shown({ id: '123', title: 'Long', body: { export_view: { value: long } } }) });
    answer(() => new Response('{}', { status: 404 }));
    expect(md(await readPage(address, quiet))).toContain('end');
    const runs = ran();
    expect(runs.length).toBeGreaterThan(1);
    expect(runs.map(r => /t\.slice\((\d+),/.exec(r.input)![1])).toEqual(runs.map((_, k) => String(k * PART_CHARS)));
  });

  test('a page that changes while it is read, or is too long, imports nothing', async () => {
    answer(() => new Response('{}', { status: 404 }));
    const page = (n: number) => shown({ id: '123', title: 'L', body: { export_view: { value: 'x'.repeat(n) } } });
    fakeChrome({ export_view: [page(PART_CHARS * 2), page(PART_CHARS * 2 + 7)] });
    expect(await why()).toMatch(/changed while it was read/);
    fakeChrome({ export_view: page(PART_CHARS * 21) });
    expect(await why()).toMatch(/too long.*nothing was imported/);
    expect(ran()).toHaveLength(1);
  });

  test('why Chrome could not read it', async () => {
    answer(() => new Response('{}', { status: 404 }));
    fakeChrome({ export_view: shown(NO_PAGE) });
    expect(await why()).toMatch(/no such page, or the account/);
    fakeChrome({ export_view: shown('{\n"body": \n[cut off here: this tool result is too long to check for sensitive data, so what follows is left out. Read a smaller part.]') });
    expect(await why()).toMatch(/too long.*nothing was imported/);
    fakeChrome({ export_view: shown('Log in to continue') });
    expect(await why()).toMatch(/logged in there/);
    fakeChrome({ export_view: shown({ id: '9', title: 'Another', body: { export_view: { value: 'x' } } }) });
    expect(await why()).toMatch(/did not answer with the page/);
    fakeChrome({ export_view: 'Permission denied for this site' });
    expect(await why()).toMatch(/Permission denied for this site.*allowed on acme\.atlassian\.net/);
    process.env.PATH = home;
    expect(await why()).toMatch(/no `claude` command/);
  });
});

test('specfit import <address>: the design, its source and what was left out; without claude, what to do', () => {
  const root = join(import.meta.dir, '..');
  const mock = join(home, 'mock.ts');
  const run = (reply: string, ...extra: string[]) => {
    writeFileSync(mock, `globalThis.fetch = (async () => ${reply}) as any;`);
    return spawnSync(process.execPath, ['--preload', mock, join(root, 'bin/specfit.ts'), 'import', `${site}/wiki/spaces/A/pages/123/T`, ...extra], { cwd: home, env: { ...process.env, PATH: '/usr/bin:/bin', HOME: home, SPECFIT_HOME: join(home, 'd') }, encoding: 'utf8', input: '', timeout: 20_000 });
  };
  const no = run(`new Response('{}', { status: 404 })`);
  expect(no.status).toBe(1);
  expect(no.stderr).toMatch(/only after a login.*no `claude` command/);
  expect(existsSync(join(home, 'd', 'T'))).toBe(false);

  const dir = join(home, 'd');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=import', process.execPath, join(root, 'tests/fake-agent.ts')], loginHint: 'x' } }));
  const yes = run(`Response.json({ id: '123', title: 'Booking flow', body: { export_view: { value: '<p>hi</p><img src="/wiki/a.png">' } } })`);
  expect(yes.stderr).toBe(yes.stderr.replace(/specfit: .*/, ''));
  expect(yes.status).toBe(0);
  expect(yes.stdout).toContain('1 picture was not imported');
  expect(yes.stdout).toContain('Converted "Booking flow" into');
  expect(readFileSync(join(dir, 'Booking-flow', 'source', 'confluence-123.html'), 'utf8')).toContain('<h1>Booking flow</h1>');
});

test('a title with brackets is listed as it reads, not with its Markdown escapes', () => {
  expect(plainTitle('\\[Draft\\] a\\_b C:\\dir')).toBe('[Draft] a_b C:\\dir');
});
