// A PRD design before its design: the scope card, then the generating card, then Discuss.
// Run: bunx playwright test tests/ui/prd.spec.ts
import type { Page } from '@playwright/test';
import { expect, test, useFake } from './app.ts';

test.use({ fixture: 'empty' });

async function dropPrd(page: Page) {
  await expect(page.locator('.pane.show #importZone')).toBeVisible();
  await page.evaluate(() => {
    const d = new DataTransfer();
    d.items.add(new File(['# Group booking\n\nGroups of up to six book a class together.\n'], 'prd.md', { type: 'text/markdown' }));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
  });
}

test('after a PRD import the card lists the pieces; the pick and the note are sent, the design is written, and Discuss opens', async ({ page, app }) => {
  useFake(app, 'prd', { FAKE_WAIT: '1500' });
  await page.goto(app.url);
  await dropPrd(page);
  const card = page.locator('#scopeCard');
  await expect(card.locator('h3')).toHaveText('哪幾塊是你負責的？');
  await expect(card.locator('.sc-piece b')).toHaveText(['Booking API', 'Seat & waitlist data', 'Booking UI']);
  await expect(page.locator('#docSub')).toHaveText('PRD · 還沒有 design');
  await expect(page.locator('.pane.show .prd-wait')).toContainText('在右邊選好你負責的範圍');
  await expect(page.locator('#rail')).toHaveClass(/dim/);
  // The PRD itself is there to read, its title not repeated.
  await expect(page.locator('.pane.show .prd-src')).toContainText('Groups of up to six book a class together.');
  await expect(page.locator('.pane.show .prd-src h3')).toHaveCount(0);
  await card.locator('[data-piece=booking-api]').check();
  await card.locator('[data-piece=seat-data]').check();
  await page.locator('#scNote').fill('Payment is a call to the charge API.');
  const sent = page.waitForRequest(r => r.url().endsWith('api/prd/scope'));
  await page.locator('#scGo').click();
  expect((await sent).postDataJSON()).toMatchObject({ picked: ['booking-api', 'seat-data'], note: 'Payment is a call to the charge API.' });
  await expect(page.locator('.sc-card h3')).toHaveText('依你選的範圍寫 design');
  await expect(page.locator('#docSub')).toHaveText('PRD · 正在產生 design');
  await expect(page.locator('.sc-intro h3')).toHaveText('接下來跟平常一樣迭代', { timeout: 20_000 });
  await expect(page.locator('#docSub')).toHaveText(/^v\d+ · 從 PRD 產生$/);
  await expect(page.locator('#rail')).not.toHaveClass(/dim/);
  await expect(page.locator('.prd-src')).toHaveCount(0);
  expect(app.md()).toContain('```flow id=booking-flow');
  expect(app.errors).toEqual([]);
});

test('when the agent cannot divide the PRD, the card says why and offers Retry; a note alone is a scope', async ({ page, app }) => {
  useFake(app, 'crash');
  await page.goto(app.url);
  await dropPrd(page);
  await expect(page.locator('.sc-err')).toContainText('agent 沒能完成。');
  await expect(page.locator('#scAgain')).toHaveText('Retry / 再試一次');
  await page.locator('#scNote').fill('The booking API only.');
  const sent = page.waitForRequest(r => r.url().endsWith('api/prd/scope'));
  await page.locator('#scGo').click();
  expect((await sent).postDataJSON()).toMatchObject({ picked: [], note: 'The booking API only.' });
  // The agent fails again: back on the card, the note kept.
  await expect(page.locator('.sc-err')).toBeVisible();
  await expect(page.locator('#scNote')).toHaveValue('The booking API only.');
});

test('a new PRD reference offers to write the design again; Regenerate makes one new version', async ({ page, app }) => {
  useFake(app, 'prd', { FAKE_WAIT: '2500' });
  await page.goto(app.url);
  await dropPrd(page);
  await page.locator('#scopeCard [data-piece=booking-api]').check();
  await page.locator('#scGo').click();
  await expect(page.locator('.sc-intro')).toBeVisible({ timeout: 20_000 });
  await page.locator('#btnRefs').click();
  await expect(page.locator('#rfWarn')).toBeEmpty();
  await page.locator('#rfUrl').fill('https://example.com/prd-v2');
  await page.locator('#rfPrd').check();
  await page.locator('#rfAdd button').click();
  await expect(page.locator('.rf-ref', { hasText: 'prd-v2' }).locator('.rf-tag.new')).toHaveText('新加');
  await expect(page.locator('.rf-warn')).toContainText('PRD 變了。');
  await page.locator('#rfNotNow').click();
  await expect(page.locator('.rf-warn')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#btnRefs').click();
  await page.locator('#rfRegen').click();
  await expect(page.locator('#rfModal')).toHaveCount(0);
  await expect(page.locator('.sc-card h3')).toHaveText('依你選的範圍寫 design');
  // The design there stays on view while it is written again: no PRD placeholder, no dimmed views.
  await expect(page.locator('.pane.show .prd-wait')).toHaveCount(0);
  await expect(page.locator('.pane.show .prd-src')).toHaveCount(0);
  await expect(page.locator('#rail')).not.toHaveClass(/dim/);
  await expect(page.locator('#docSub')).toHaveText('正在重新產生 design');
  await expect(page.locator('.sc-intro')).toBeVisible({ timeout: 20_000 });
  const h = (await (await fetch(`${app.url}api/doc`)).json()) as { history: { note: string }[] };
  expect(h.history.at(-1)!.note).toBe('regenerate');
  expect(app.errors).toEqual([]);
});

test('when the request for the pieces is refused, the card stops reading, says why, and Retry asks again', async ({ page, app }) => {
  useFake(app, 'prd');
  let refuse = true;
  await page.route('**/api/prd/propose', r => (refuse ? r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'busy: the agent is applying comments' }) }) : r.continue()));
  await page.goto(app.url);
  await dropPrd(page);
  await expect(page.locator('.sc-err')).toContainText('busy: the agent is applying comments');
  await expect(page.locator('#scopeCard .sc-spin')).toHaveCount(0);
  await expect(page.locator('#scAgain')).toBeEnabled();
  await expect(page.locator('#scGo')).toBeEnabled();
  refuse = false;
  await page.locator('#scAgain').click();
  await expect(page.locator('#scopeCard .sc-piece')).toHaveCount(3);
  await expect(page.locator('.sc-err')).toHaveCount(0);
});

test('R8 while the design is written the page keeps its event stream, hidden or not, and hears the end', async ({ page, app }) => {
  useFake(app, 'prd', { FAKE_WAIT: '1500' });
  await page.goto(app.url);
  await dropPrd(page);
  const card = page.locator('#scopeCard');
  await card.locator('[data-piece=booking-api]').check();
  await page.locator('#scGo').click();
  await expect(page.locator('#docSub')).toHaveText('PRD · 正在產生 design');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // The end is heard while hidden: the stream was kept until then (it is given back after the round, as for any round).
  await expect(page.locator('#docSub')).toHaveText(/^v\d+ · 從 PRD 產生$/, { timeout: 20_000 });
  expect(app.errors).toEqual([]);
});

test('N3 a page hidden while Regenerate reads the PRD keeps its event stream and hears the design written again', async ({ page, app }) => {
  useFake(app, 'prd', { FAKE_WAIT: '1200' });
  await page.goto(app.url);
  await dropPrd(page);
  await page.locator('#scopeCard [data-piece=booking-api]').check();
  await page.locator('#scGo').click();
  await expect(page.locator('.sc-intro')).toBeVisible({ timeout: 20_000 });
  await page.locator('#btnRefs').click();
  await page.locator('#rfUrl').fill('https://example.com/prd-v2');
  await page.locator('#rfPrd').check();
  await page.locator('#rfAdd button').click();
  await expect(page.locator('.rf-warn')).toContainText('PRD 變了。');
  // Reading the PRD pages takes a while: the request reaches the server late.
  await page.route('**/api/prd/regenerate', async route => {
    await new Promise(r => setTimeout(r, 1500));
    await route.continue();
  });
  await page.locator('#rfRegen').click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => ((await (await fetch(`${app.url}api/doc`)).json()) as { history: { note: string }[] }).history.at(-1)!.note, { timeout: 20_000 }).toBe('regenerate');
  // Heard while hidden: the page shows the new version without being shown again.
  const v = ((await (await fetch(`${app.url}api/doc`)).json()) as { version: number }).version;
  await expect(page.locator('#docSub')).toHaveText(`v${v} · 從 PRD 產生`);
  expect(app.errors).toEqual([]);
});
