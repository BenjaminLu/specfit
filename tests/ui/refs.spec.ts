// The References modal: add a page and mark it as a PRD, add a Figma file, and the header and
// Prose follow; followed pages show their versions, stop or start being followed, and their changes are reviewed. Run: bunx playwright test tests/ui/refs.spec.ts
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, open, setPages, test, useFake, type App } from './app.ts';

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
  // One click a role: a PRD, a Specfit design, a plain page again; the References line follows.
  await page.locator('.rf-ref .rf-tag').click();
  await expect(page.locator('.rf-ref .rf-tag')).toHaveText('Design');
  await expect.poll(() => app.md()).toContain('- Design: ');
  await page.locator('.rf-ref .rf-tag').click();
  await expect(page.locator('.rf-ref .rf-tag')).toHaveText('page');
  await expect.poll(() => app.md()).toContain('- Page: ');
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

const UP = {
  prd: 'https://acme.atlassian.net/wiki/spaces/PM/pages/2001/Coffee+class+booking',
  design: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/2077/Coffee+class+API+design',
  doc: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/1888/Booking+error+codes',
  figma: 'https://www.figma.com/design/AbC123/Coffee-app',
};
const row = (page: Page, url: string) => page.locator('#rfPages .rf-ref').filter({ has: page.locator(`.rf-u[title="${url}"]`) });
const local = (app: App) => JSON.parse(readFileSync(join(app.dir, '.local.json'), 'utf8')) as { refs: { url: string; follow: boolean; seen?: { version: number }; latest?: number }[] };

test.describe('followed references', () => {
  test.use({ fixture: 'upstream' });

  test('an updated page shows its versions and Review changes', async ({ page, app }) => {
    await open(page, app, 'prose');
    await page.locator('#btnRefs').click();
    // The check the page ran when it opened found the PRD where it was.
    await expect(row(page, UP.prd).locator('.rf-meta')).toHaveText('v9 · up to date');
    const design = row(page, UP.design);
    await expect(design).toHaveClass(/upd/);
    await expect(design.locator('.rf-tag').first()).toHaveText('Design');
    await expect(design.locator('.rf-tag.design')).toHaveAttribute('title', /^Specfit design · coffee-api · version 1\. /);
    await expect(design.locator('.rf-tag.upd')).toHaveText('v14 → v16');
    await expect(design.locator('.rf-tag.upd')).toHaveAttribute('title', 'You last took in v14; Confluence now has v16');
    await expect(design.locator('[data-review]')).toHaveText('Review changes');
    await expect(row(page, UP.doc)).toHaveClass(/off/);
    await expect(row(page, UP.doc).locator('.rf-meta')).toHaveText('v3 · not followed');
    await expect(row(page, UP.figma).locator('.rf-meta')).toHaveText('link only');
    // Check for updates: the PRD has a new version, the Design page cannot be read and says why.
    setPages(app, { [UP.prd]: 10, [UP.design]: 'needs a login', [UP.doc]: 5, delay: 400 });
    await page.locator('#rfCheck').click();
    await expect(page.locator('#rfCheck')).toHaveText(/^Checking… \(\d \/ 2\)$/);
    await expect(page.locator('#rfCheck')).toHaveText('Check for updates');
    await expect(row(page, UP.prd).locator('.rf-tag.upd')).toHaveText('v9 → v10');
    await expect(row(page, UP.design).locator('.rf-err')).toContainText('needs a login');
    await expect(row(page, UP.design).locator('.rf-tag.upd')).toHaveText('v14 → v16');
    // A page no longer followed has nothing to say about the last check.
    await row(page, UP.design).locator('[data-more]').click();
    await row(page, UP.design).locator('[data-follow]').click();
    await expect(row(page, UP.design)).toHaveClass(/off/);
    await expect(row(page, UP.design).locator('.rf-err')).toHaveCount(0);
    expect(app.errors).toEqual([]);
  });

  test('a page found to be a Specfit design by mistake is made a plain page with one click', async ({ page, app }) => {
    await open(page, app, 'prose');
    await page.locator('#btnRefs').click();
    const design = row(page, UP.design);
    await expect(design.locator('.rf-tag').first()).toHaveText('Design');
    await design.locator('.rf-tag').first().click();
    await expect(design.locator('.rf-tag').first()).toHaveText('page');
    expect(local(app).refs.find(r => r.url === UP.design)).not.toHaveProperty('role');
    expect(app.errors).toEqual([]);
  });

  test('Review changes runs a round, and Discuss opens when it ends', async ({ page, app }) => {
    useFake(app, 'review');
    await open(page, app, 'prose');
    await page.locator('#btnRefs').click();
    await row(page, UP.design).locator('[data-review]').click();
    await expect(page.locator('#rfModal')).toHaveCount(0);
    await expect(page.locator('.side .tab[data-tab="discuss"]')).toHaveClass(/\bactive\b/, { timeout: 20_000 });
    expect(app.md()).toContain('To confirm: the upstream page now asks for a phone');
    await expect(page.locator('#statBtn')).not.toContainText('updated');
    expect(local(app).refs.find(r => r.url === UP.design)).toMatchObject({ seen: { version: 16 } });
  });

  test('while a review runs, Apply and Undo say the agent is reviewing the change', async ({ page, app }) => {
    // useFake's specfit.json names no language: the page follows the zh-TW browser.
    useFake(app, 'review', { FAKE_STEP: '4000' });
    await open(page, app, 'prose');
    await page.locator('#btnRefs').click();
    await row(page, UP.design).locator('[data-review]').click();
    await expect(page.locator('#agentHead')).toHaveText('agent 正在檢視 Coffee class API design 的改動…');
    await page.keyboard.press('Shift+A');
    await expect(page.locator('.toast').last()).toHaveText('agent 正在檢視 Coffee class API design 的改動，等它結束再套用');
    await page.keyboard.press('z');
    await expect(page.locator('.toast').last()).toHaveText('agent 正在檢視 Coffee class API design 的改動，等它結束再撤銷或重做');
    // Review changes waits, and says why.
    await page.locator('#btnRefs').click();
    const review = row(page, UP.design).locator('[data-review]');
    await expect(review).toBeDisabled();
    await expect(review).toHaveAttribute('title', 'agent 正在處理，等它結束再檢視改動');
  });

  test('Stop following dims the row and keeps its version', async ({ page, app }) => {
    await open(page, app, 'prose');
    await page.locator('#btnRefs').click();
    const design = row(page, UP.design);
    await design.locator('[data-more]').click();
    const menu = design.locator('.popmenu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.vitem')).toHaveText(['Stop followingStays at v14; a newer version is not mentioned', 'Remove this reference']);
    await menu.locator('[data-follow]').click();
    await expect(design).toHaveClass(/off/);
    await expect(design.locator('.rf-meta')).toHaveText('v14 · not followed');
    await expect(design.locator('[data-review]')).toHaveCount(0);
    await expect(page.locator('#statBtn')).not.toContainText('updated');
    expect(local(app).refs.find(r => r.url === UP.design)).toMatchObject({ follow: false, seen: { version: 14 } });
    // Remove takes it away.
    await design.locator('[data-more]').click();
    await design.locator('[data-del]').click();
    await expect(row(page, UP.design)).toHaveCount(0);
    expect(app.errors).toEqual([]);
  });

  test('Follow again', async ({ page, app }) => {
    await open(page, app, 'prose');
    await page.locator('#btnRefs').click();
    const doc = row(page, UP.doc);
    await doc.locator('[data-more]').click();
    await expect(doc.locator('.popmenu [data-follow]')).toHaveText('Follow againFrom the version on Confluence now');
    await doc.locator('.popmenu [data-follow]').click();
    // From the version on Confluence then: v5, no update from v3.
    await expect(doc).not.toHaveClass(/off/);
    await expect(doc.locator('.rf-meta')).toHaveText('v5 · followed');
    await expect(doc.locator('.rf-tag.upd')).toHaveCount(0);
    expect(local(app).refs.find(r => r.url === UP.doc)).toMatchObject({ follow: true, seen: { version: 5 } });
    expect(app.errors).toEqual([]);
  });

  test('the status line counts updated references', async ({ page, app }) => {
    await open(page, app);
    const upd = page.locator('#statBtn .upd');
    await expect(upd).toHaveText('1 reference updated');
    await expect(page.locator('#statBtn')).toContainText(' · 1 reference updated');
    const amberInk = await page.evaluate(() => {
      const s = document.createElement('span');
      s.style.color = 'var(--amber-ink)';
      document.body.append(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    });
    await expect(upd).toHaveCSS('color', amberInk);
    setPages(app, { [UP.prd]: 12, [UP.design]: 16, [UP.doc]: 5 });
    // The check the page started when it opened may still run: a second one waits for it.
    await expect.poll(() => page.evaluate(async () => (await fetch('api/refs/check', { method: 'POST' })).status)).toBe(202);
    await expect(upd).toHaveText('2 references updated');
  });

  test('the coach line shows once', async ({ page, app }) => {
    await page.addInitScript(() => localStorage.setItem('sf-hint', 'off'));
    await open(page, app);
    const coach = page.locator('#coach');
    await expect(coach).toBeVisible();
    await expect(coach).toContainText('Referenced pages have new versions');
    await expect(coach.locator('.step')).toHaveText(['Open References', 'Review changes', 'Decide them one by one in Discuss']);
    await coach.locator('[data-coach-off]').click();
    await expect(coach).toBeHidden();
    await page.reload();
    await expect(page.locator('#statBtn .upd')).toHaveText('1 reference updated');
    await expect(coach).toBeHidden();
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('on a phone the row wraps and the menu stays on screen', async ({ page, app }) => {
      await open(page, app, 'prose');
      await page.locator('#btnRefs').click();
      const design = row(page, UP.design);
      const u = (await design.locator('.rf-u').boundingBox())!;
      const btn = (await design.locator('[data-review]').boundingBox())!;
      expect(btn.y).toBeGreaterThan(u.y + u.height - 1);
      await design.locator('[data-more]').click();
      const m = (await design.locator('.popmenu').boundingBox())!;
      expect(m.x).toBeGreaterThanOrEqual(0);
      expect(m.x + m.width).toBeLessThanOrEqual(390);
      expect(m.y + m.height).toBeLessThanOrEqual(844);
    });
  });
});
