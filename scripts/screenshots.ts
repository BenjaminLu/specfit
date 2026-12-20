// The README's pictures: screenshots of the built page on fixtures/coffee-en, taken with
// Playwright's Chromium. Every agent round runs tests/fake-agent.ts (through
// tests/bin/claude, so the page shows Claude Code), and the discussion is tests/ui/discuss-agent.ts;
// the real agent never runs.
// Writes docs/images/*.webp (cwebp must be on PATH).
//
//   bun scripts/screenshots.ts

import { chromium, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePageUrl, type Page as ConfluencePage } from '../src/confluence.ts';
import { startServer } from '../src/server.ts';
import type { Pages } from '../src/upstream.ts';
import { discussAgent } from '../tests/ui/discuss-agent.ts';

const repo = join(import.meta.dir, '..');
const outDir = join(repo, 'docs/images');
const shim = join(repo, 'tests/bin/claude');
const MAX_BYTES = 300 * 1024;

const root = mkdtempSync(join(tmpdir(), 'specfit-shots-'));
/** The designs folder; the page writes its path as `~/Specfit`, as a reader of the README has it. */
const home = join(root, 'Specfit');
const dir = join(home, 'coffee');
mkdirSync(dir, { recursive: true });
cpSync(join(repo, 'fixtures/coffee-en/design.md'), join(dir, 'design.md'));

/** The shared specfit.json: the fake agent in `mode` as Claude Code, the page in English. */
function useFake(mode: string, env: Record<string, string> = {}) {
  const command = ['env', `FAKE_AGENT=${mode}`, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), shim, '--restricted'];
  writeFileSync(join(home, 'specfit.json'), JSON.stringify({ agent: { command, loginHint: 'claude, then /login' }, lang: 'en' }));
}
useFake('happy');

const browser = await chromium.launch();
process.env.HOME = root; // after the launch: Playwright finds its browsers under the real one
const server = startServer({ home, name: 'coffee', port: 0, discuss: discussAgent() });
mkdirSync(outDir, { recursive: true });

// Confluence is never read: a fake answers with the versions below (as tests/ui/serve.ts does).
const UP = {
  prd: 'https://acme.atlassian.net/wiki/spaces/PM/pages/2001/Coffee+class+booking',
  design: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/2077/Coffee+class+API+design',
  doc: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/1888/Booking+error+codes',
  figma: 'https://www.figma.com/design/AbC123/Coffee-app',
};
const latest: Record<string, number> = { [UP.prd]: 9, [UP.design]: 16, [UP.doc]: 5 };
const fakePages: Pages = {
  async version(url) {
    parsePageUrl(url);
    const v = latest[url];
    if (v === undefined) throw new Error(`${url} is not a page of these pictures`);
    return v;
  },
  async read(url) {
    const version = await fakePages.version(url, () => {});
    const id = /pages\/(\d+)/.exec(url)?.[1] ?? '0';
    return { title: `Page ${id}`, input: { filename: `confluence-${id}.html`, bytes: Buffer.from(`<h1>Page ${id}</h1>`) }, images: 0, macros: [], version, design: null } satisfies ConfluencePage;
  },
};
/** A design with followed references and files of its own, on a server of its own. */
function upstreamDesign() {
  const uhome = join(root, 'upstream');
  const udir = join(uhome, 'coffee');
  mkdirSync(join(udir, 'source'), { recursive: true });
  mkdirSync(join(udir, 'files/notes'), { recursive: true });
  mkdirSync(join(udir, 'files/legacy-specs'), { recursive: true });
  cpSync(join(repo, 'fixtures/coffee-en/design.md'), join(udir, 'design.md'));
  writeFileSync(join(uhome, 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=happy', shim, '--restricted'], loginHint: 'claude, then /login' }, lang: 'en' }));
  for (const [f, t] of Object.entries({ 'confluence-2001-v9.html': '<h1>Coffee class booking</h1><p>Version 9</p>', 'confluence-2077-v14.html': '<h1>Coffee class API design</h1>', 'confluence-1888-v3.html': '<h1>Booking error codes</h1>' }))
    writeFileSync(join(udir, 'source', f), t);
  writeFileSync(join(udir, 'files/notes/brand-copy.md'), '# Brand copy\n\nSay **coffee**, never "java".\n\n- Warm, short sentences.\n- Always name the roaster.\n- Prices in whole dollars.\n');
  writeFileSync(join(udir, 'files/notes/tasting-notes.md'), '# Tasting notes\n');
  writeFileSync(join(udir, 'files/legacy-specs/booking-v1.md'), '# Booking v1\n');
  writeFileSync(join(udir, 'files/error-codes.xlsx'), 'x');
  const refs = [
    { url: UP.prd, kind: 'page', role: 'prd', follow: true, seen: { version: 9, source: 'source/confluence-2001-v9.html' } },
    { url: UP.design, kind: 'page', role: 'design', follow: true, seen: { version: 14, source: 'source/confluence-2077-v14.html', design: 1, name: 'coffee-api' }, latest: 16 },
    { url: UP.doc, kind: 'page', follow: false, seen: { version: 3, source: 'source/confluence-1888-v3.html' } },
    { url: UP.figma, kind: 'figma', follow: false },
  ];
  writeFileSync(join(udir, '.local.json'), JSON.stringify({ refs, links: [] }));
  return startServer({ home: uhome, name: 'coffee', port: 0, discuss: discussAgent(), pages: fakePages });
}

async function shot(page: Page, name: string) {
  await page.mouse.move(0, 0);
  // No toast left over a picture.
  await page.locator('#toasts .toast').first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(400);
  // Everything the picture shows: the language menu counts by the choice it shows, not the ones it would open on.
  const text = await page.evaluate(() => {
    const menu = document.querySelector<HTMLSelectElement>('#lang');
    const all = document.body.innerText;
    return menu ? `${all.replace(menu.innerText, '')}\n${menu.selectedOptions[0]?.text ?? ''}` : all;
  });
  const cjk = text.match(/.*[\u3000-\u9fff].*/);
  if (cjk) throw new Error(`${name}: the pictures are in English, but the page shows "${cjk[0]}"`);
  const png = join(root, `${name}.png`);
  await page.screenshot({ path: png });
  const webp = join(outDir, `${name}.webp`);
  for (const q of [82, 72, 62]) {
    const r = spawnSync('cwebp', ['-quiet', '-q', String(q), png, '-o', webp]);
    if (r.status !== 0) throw new Error(`cwebp: ${r.stderr}`);
    if (statSync(webp).size <= MAX_BYTES) break;
  }
  console.log(`${webp}  ${Math.round(statSync(webp).size / 1024)} KB`);
}

async function open(colorScheme: 'light' | 'dark', hash: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme });
  const page = await ctx.newPage();
  // A first visit shows a coach line; the pictures show the page as it is in use.
  await page.addInitScript(() => localStorage.setItem('sf-hint', 'off'));
  await page.goto(`${server.url}#${hash}`);
  await page.locator('.pane.show .content').waitFor();
  const coach = page.locator('#coach [data-coach-off]');
  if (await coach.isVisible()) await coach.click();
  return page;
}

const post = (page: Page, path: string, body?: unknown) =>
  page.evaluate(
    async ([path, body]) => (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).status,
    [path, body] as const,
  );

try {
  // 1. The sequence view, as it opens.
  let page = await open('light', 'sequence');
  await shot(page, 'sequence');

  // 2. Discuss: the first question, with the part it is about lit up; then the same with the middle maximised.
  await page.keyboard.press('d');
  await page.locator('.chat-empty [data-disc="start"], [data-disc="start"]').first().click();
  await page.locator('#sideBody [role="radio"]').first().click();
  // Widen: the panel takes about half the window, and the diagram refits beside it.
  await page.locator('.side-acts [data-side="wide"]').click();
  await page.waitForTimeout(500);
  await shot(page, 'discuss');
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await page.locator('#app.max').waitFor();
  await shot(page, 'maximised');
  await page.keyboard.press('f');
  await page.context().close();
  page = await open('light', 'sequence');

  // 3. The API view, with the signing card open.
  await page.keyboard.press('5');
  await page.locator('.pane.show .op.auth').first().scrollIntoViewIfNeeded();
  await page.locator('.pane.show [data-sig-out]').first().waitFor();
  await page.waitForFunction(() => !!document.querySelector('.pane.show [data-sig-out]')?.textContent);
  await shot(page, 'api');

  // 4. Comment mode: a comment already left (its dot), and a message circled with the note being written.
  await page.keyboard.press('3');
  expect201(await post(page, 'api/comments', { target: 'sequence:booking#m1', text: 'Show the seats left on this screen' }));
  expect201(await post(page, 'api/comments', { target: 'erd:core#bookings', text: 'Keep a status: pending / confirmed / cancelled' }));
  await page.reload();
  await page.locator('.pane.show .content').waitFor();
  await page.keyboard.press('3');
  await page.locator('.pane.show .cdot').first().waitFor();
  await page.keyboard.press('c');
  await page.locator('.pane.show [data-eid="sequence:booking#m4"] text.lbl').first().click();
  await page.locator('#popText').fill('Check the seats before booking; answer 409 when the class is full');
  await shot(page, 'comment');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // 5. An apply round with the fake agent, then the changes it made.
  useFake('two', { FAKE_STEP: '300' });
  await page.waitForTimeout(600);
  expect201(await post(page, 'api/comments', { target: 'sequence:booking#m4', text: 'Check the seats before booking; answer 409 when the class is full' }));
  await page.reload();
  await page.locator('.pane.show .content').waitFor();
  await page.keyboard.press('3');
  await page.keyboard.press('Shift+A');
  await page.locator('#status .agent').waitFor();
  await page.locator('#status .agent').waitFor({ state: 'detached', timeout: 20_000 });
  await page.locator('.tab[data-tab="changes"]').click();
  await shot(page, 'changes');

  // 6. The chat, in a new conversation, answering a question about the selected message.
  useFake('replace', {
    FAKE_SAY:
      'It goes to `openapi:api#postBookings`, which now checks the seats first. When the class is full it answers 409 and the app asks for another time; nothing is written to `erd:core#bookings`.',
  });
  await page.waitForTimeout(600);
  await page.locator('.tab[data-tab="chat"]').click();
  await page.locator('[data-chat="new"]').click();
  await page.locator('.chat-empty').waitFor();
  await page.locator('.pane.show [data-eid="sequence:booking#m4"] text.lbl').first().click();
  await page.locator('#chatIn').fill('What happens here when the class is full?');
  await page.locator('#chatIn').press('Enter');
  await page.locator('#sideBody .msg-a').last().waitFor();
  await page.waitForFunction(() => !document.querySelector('#status .agent'));
  await shot(page, 'chat');
  await page.context().close();

  // 7. The same design in the dark theme, with the round's changes marked.
  page = await open('dark', 'sequence');
  await page.locator('.tab[data-tab="changes"]').click();
  await shot(page, 'dark');
  await page.context().close();

  // 8. References: roles, follow state, and a page with an update to review.
  const up = upstreamDesign();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme: 'light' });
    const upage = await ctx.newPage();
    await upage.addInitScript(() => localStorage.setItem('sf-hint', 'off'));
    await upage.goto(`${up.url}#prose`);
    await upage.locator('.pane.show .content').waitFor();
    const c = upage.locator('#coach [data-coach-off]');
    if (await c.isVisible()) await c.click();
    await upage.locator('#btnRefs').click();
    await upage.locator('#rfPages .rf-ref .rf-tag.upd').first().waitFor();
    await shot(upage, 'references');
    await upage.locator('#rfDone').click();

    // 9. The tree under Document: reference pages and files, one file shown read-only in the middle.
    await upage.locator('[data-dir="files/notes"]').click();
    await upage.locator('#ftree .fnode', { hasText: 'brand-copy.md' }).click();
    await upage.locator('.ro-bar').waitFor();
    await shot(upage, 'files');
    await ctx.close();
  } finally {
    await up.stop();
  }

  // 10. The home page's Import form: related files listed, one refused with its reason.
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1240 }, deviceScaleFactor: 1.5, colorScheme: 'light' });
    const hpage = await ctx.newPage();
    await hpage.addInitScript(() => localStorage.setItem('sf-hint', 'off'));
    const homeServer = startServer({ home, port: 0, pages: fakePages });
    try {
      await hpage.goto(`${homeServer.url}?lang=en`);
      await hpage.locator('#btnImport').click();
      await hpage.locator('#impKind [data-kind=design]').click();
      await hpage.locator('#impFile').setInputFiles({ name: 'booking-rules.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
      await hpage.evaluate(() => {
        const dt = new DataTransfer();
        for (const p of ['brand/brand-copy.md', 'notes/tasting-notes.md', 'legacy/booking-v1.md', '.env']) dt.items.add(new File(['hello ' + p], p, { type: 'text/plain' }));
        dt.items.add(new File([new Uint8Array(21 * 1024 * 1024)], 'recording.mov'));
        const el = document.querySelector('#impFilesDrop')!;
        el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      });
      await hpage.locator('#impFilesList li').nth(4).waitFor();
      await hpage.locator('#impFilesDrop').scrollIntoViewIfNeeded();
      await shot(hpage, 'import');
    } finally {
      await ctx.close();
      await homeServer.stop();
    }
  }
} finally {
  await browser.close();
  await server.stop();
  rmSync(root, { recursive: true, force: true });
}

function expect201(status: number) {
  if (status !== 201) throw new Error(`expected 201, got ${status}`);
}
process.exit(0);
