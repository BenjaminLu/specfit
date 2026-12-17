// The References modal: add a page and mark it as a PRD, add a Figma file, and the header and
// Prose follow. Run: bunx playwright test tests/ui/refs.spec.ts
import { expect, open, test } from './app.ts';

test.use({ lang: 'en' });

test('references are added from the header, and Prose shows them in their own box', async ({ page, app }) => {
  await open(page, app, 'prose');
  await expect(page.locator('#btnRefs')).toHaveText('References · 0');
  await page.locator('#btnRefs').click();
  await expect(page.locator('#rfModal')).toBeVisible();
  await page.locator('#rfUrl').fill('https://acme.atlassian.net/wiki/spaces/X/pages/1/A');
  await page.locator('#rfAdd button').click();
  await expect(page.locator('.rf-ref')).toHaveCount(1);
  await expect(page.locator('.rf-ref .rf-tag')).toHaveText('page');
  await page.locator('.rf-ref .rf-tag').click();
  await expect(page.locator('.rf-ref .rf-tag')).toHaveText('PRD');
  await page.locator('#rfUrl').fill('https://www.figma.com/design/AbC/B');
  await page.locator('#rfAdd button').click();
  await expect(page.locator('.rf-ref .rf-tag')).toHaveText(['PRD', 'Figma']);
  await page.locator('#rfDone').click();
  await expect(page.locator('#rfModal')).toHaveCount(0);
  await expect(page.locator('#btnRefs')).toHaveText('References · 2');
  const box = page.locator('.pane.show .refs-box');
  await expect(box.locator('h3')).toHaveText('References');
  await expect(box.locator('a')).toHaveText(['acme.atlassian.net/…/1/A', 'www.figma.com/…/AbC/B']);
  // Escape closes it, as it closes Export.
  await page.locator('#btnRefs').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#rfModal')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});
