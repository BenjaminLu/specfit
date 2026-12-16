// The README's pictures: screenshots of the built page on fixtures/coffee-en, taken with
// Playwright's Chromium. Every agent round runs tests/fake-agent.ts (through
// tests/bin/claude, so the page shows Claude Code), and the discussion is tests/ui/discuss-agent.ts;
// the real agent never runs.
// Writes docs/images/*.webp (cwebp must be on PATH).
//
//   bun scripts/screenshots.ts

import { chromium, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';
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
} finally {
  await browser.close();
  await server.stop();
  rmSync(root, { recursive: true, force: true });
}

function expect201(status: number) {
  if (status !== 201) throw new Error(`expected 201, got ${status}`);
}
process.exit(0);
