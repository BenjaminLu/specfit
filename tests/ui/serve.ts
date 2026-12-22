// Starts Specfit on a temp copy of the fixture for the page suite and prints
// {"url","dir"} as one JSON line. Ends when stdin closes or on SIGTERM.
// argv: [lang] [empty|home] [discuss]: `-` for no lang; `empty` starts a design with only its title (the import page);
// `bare` starts on a home that does not exist; `home` starts on the whole folder, with no design named: the home page, over two designs (coffee, tea) and a
// folder it cannot read. The printed `dir` is then coffee's.
// `redis` is the English coffee fixture, which has a Redis block.
// `upstream` is coffee with followed references (a PRD up to date at v9, a Design at v14 with v16 out, a page not
// followed, a Figma link). In every mode pages are never read from Confluence (references, a regenerate, an import by
// address): a fake answers from `pages.json` beside the home folder, `{ "<url>": version, "<url>": "why it fails", "delay": ms }`, which a test can rewrite (app.ts setPages).
// `discuss` names the Discuss tab's scripted agent (discuss-agent.ts); Chat's is chat-agent.ts. The real ones never run here.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePageUrl, type Page } from '../../src/confluence.ts';
import { startServer } from '../../src/server.ts';
import { sourceMacro } from '../../src/source-macro.ts';
import type { Pages } from '../../src/upstream.ts';
import type { Issues } from '../../src/issues.ts';
import { chatAgent } from './chat-agent.ts';
import { discussAgent } from './discuss-agent.ts';

const root = mkdtempSync(join(tmpdir(), 'specfit-ui-'));
const dir = join(root, 'design', 'coffee');
const bare = process.argv[3] === 'bare';
if (!bare) mkdirSync(dir, { recursive: true });
if (bare) {
  // nothing on disk: the home does not exist yet
} else if (process.argv[3] === 'empty') writeFileSync(join(dir, 'design.md'), '# coffee\n');
else if (process.argv[3] === 'redis') cpSync(join(import.meta.dir, '../../fixtures/coffee-en/design.md'), join(dir, 'design.md'));
else cpSync(join(import.meta.dir, '../../fixtures/coffee/design.md'), join(dir, 'design.md'));
const lang = process.argv[2] === '-' ? undefined : process.argv[2];
if (lang && !bare) writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ lang }));
const homeFixture = process.argv[3] === 'home';
if (homeFixture) {
  const comment = (id: string) => `<!-- @sf-comment id=${id} target="prose:doc#p-goal" at=2026-12-16T10:00 status=open -->note ${id}<!-- /@sf-comment -->\n`;
  mkdirSync(join(root, 'design', 'tea'));
  writeFileSync(join(root, 'design', 'tea', 'design.md'), `# 紅茶研究\n\n${comment('c1')}\n${comment('c2')}`);
  mkdirSync(join(root, 'design', 'broken', 'design.md'), { recursive: true });
  // coffee was last changed an hour ago: tea is the newest.
  const hourAgo = new Date(Date.now() - 3_600_000);
  utimesSync(join(dir, 'design.md'), hourAgo, hourAgo);
}

const UP = {
  prd: 'https://acme.atlassian.net/wiki/spaces/PM/pages/2001/Coffee+class+booking',
  design: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/2077/Coffee+class+API+design',
  doc: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/1888/Booking+error+codes',
  figma: 'https://www.figma.com/design/AbC123/Coffee-app',
};
const pagesFile = join(root, 'pages.json');
const coffee = join(import.meta.dir, '../../fixtures/coffee/design.md');
/** The upstream design's newer version: its booking asks for a phone too. */
const withPhone = () => readFileSync(coffee, 'utf8').replace('required: [class_id, name, email]', 'required: [class_id, name, email, phone]');
const pageId = (url: string) => /pages\/(\d+)/.exec(url)?.[1] ?? '0';
const designHtml = (md: string, v: number) => `<h1>Coffee class API design</h1>${sourceMacro('coffee-api', v, md, 'en')}`;
/** Confluence as pages.json says it is now. */
const fakePages: Pages = {
  async version(url) {
    parsePageUrl(url); // refuses what is not a Confluence page, as the real reader does
    const all = JSON.parse(readFileSync(pagesFile, 'utf8')) as Record<string, number | string>;
    await new Promise(r => setTimeout(r, Number(all.delay ?? 0)));
    const v = all[url];
    if (typeof v !== 'number') throw new Error(typeof v === 'string' ? v : `${url} is not a page of this test`);
    return v;
  },
  async read(url) {
    const version = await fakePages.version(url, () => {});
    const design = url === UP.design ? { name: 'coffee-api', version: 2, md: withPhone() } : null;
    const html = design ? designHtml(design.md, 2) : `<h1>Page ${pageId(url)}</h1><p>version ${version}</p>`;
    return { title: `Page ${pageId(url)}`, input: { filename: `confluence-${pageId(url)}.html`, bytes: Buffer.from(html) }, images: 0, macros: [], version, design } satisfies Page;
  },
};
writeFileSync(pagesFile, JSON.stringify({ [UP.prd]: 9, [UP.design]: 16, [UP.doc]: 5 }));
const issuesFile = join(root, 'issues.json');
/** GitHub as issues.json says it is now: `{ "<url>": { title, state, comments } | "why it fails" }`; never gh. */
const fakeIssues: Issues = {
  async read(url) {
    const v = (JSON.parse(readFileSync(issuesFile, 'utf8')) as Record<string, { title: string; state: string; comments?: number } | string>)[url];
    if (typeof v === 'string') throw new Error(v);
    if (!v) throw new Error(`${url} is not an issue of this test`);
    const comments = Array.from({ length: v.comments ?? 0 }, (_, i) => ({ author: 'leo', at: '2026-12-18T00:00:00Z', body: `Comment ${i + 1}` }));
    return { url, repo: 'acme/demo-app', number: Number(/(\d+)$/.exec(url)?.[1] ?? 0), pull: url.includes('/pull/'), title: v.title, state: v.state, author: 'mei', labels: [], body: 'Add a phone field.', comments };
  },
};
writeFileSync(issuesFile, '{}');
if (process.argv[3] === 'upstream') {
  const src = join(dir, 'source');
  mkdirSync(src);
  writeFileSync(join(src, 'confluence-2001-v9.html'), '<h1>Page 2001</h1><p>version 9</p>');
  writeFileSync(join(src, 'confluence-2077-v14.html'), designHtml(readFileSync(coffee, 'utf8'), 1));
  writeFileSync(join(src, 'confluence-1888-v3.html'), '<h1>Page 1888</h1><p>version 3</p>');
  const refs = [
    { url: UP.prd, kind: 'page', role: 'prd', follow: true, seen: { version: 9, source: 'source/confluence-2001-v9.html' } },
    { url: UP.design, kind: 'page', role: 'design', follow: true, seen: { version: 14, source: 'source/confluence-2077-v14.html', design: 1, name: 'coffee-api' }, latest: 16 },
    { url: UP.doc, kind: 'page', follow: false, seen: { version: 3, source: 'source/confluence-1888-v3.html' } },
    { url: UP.figma, kind: 'figma', follow: false },
  ];
  writeFileSync(join(dir, '.local.json'), JSON.stringify({ refs, links: [] }));
}
const server = startServer({ home: join(root, 'design'), name: homeFixture || bare ? undefined : 'coffee', port: 0, discuss: discussAgent(process.argv[4]), chat: chatAgent(root), pages: fakePages, issues: fakeIssues });
console.log(JSON.stringify({ url: server.url, dir }));

let done = false;
const stop = async () => {
  if (done) return;
  done = true;
  await server.stop();
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
};
process.stdin.on('end', stop);
process.stdin.on('close', stop);
process.stdin.resume();
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
