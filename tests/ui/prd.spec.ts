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
