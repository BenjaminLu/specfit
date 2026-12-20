// The header and the side panel at common laptop widths, in both languages: the design's title keeps
// room to be read (U2), and the side panel's Widen / Whole window buttons stay in view (U1).
// Run: bunx playwright test tests/ui/layout.spec.ts
import { expect, open, test } from './app.ts';

for (const lang of ['en', 'zh-TW'] as const) {
  test.describe(`${lang}`, () => {
    test.use({ fixture: 'upstream', lang });
    for (const width of [1440, 1180]) {
      test(`at ${width} px the title shows at least 12 characters and both side buttons are fully in view`, async ({ page, app }) => {
        app.write(app.md().replace(/^# .*$/m, '# Pour-over coffee class booking'));
        await page.setViewportSize({ width, height: 900 });
        await open(page, app, 'prose');
        await page.locator('.side .tab[data-tab="chat"]').click();
        // The title: as wide as its first 12 characters, in its own font.
        const room = await page.locator('#docTitle').evaluate(el => {
          const c = document.createElement('canvas').getContext('2d')!;
          c.font = getComputedStyle(el).font;
          return { has: el.clientWidth, needs: Math.floor(c.measureText((el.textContent ?? '').slice(0, 12)).width) };
        });
        expect(room.has, JSON.stringify(room)).toBeGreaterThanOrEqual(room.needs);
        // Widen and Whole window: inside the side panel and the window, not scrolled or cut off.
        const side = (await page.locator('#side').boundingBox())!;
        for (const k of ['wide', 'whole']) {
          const b = (await page.locator(`.side-acts [data-side="${k}"]`).boundingBox())!;
          expect(b, k).not.toBeNull();
          expect(b.x, k).toBeGreaterThanOrEqual(side.x);
          expect(b.x + b.width, k).toBeLessThanOrEqual(Math.min(side.x + side.width, width) + 0.5);
          await expect(page.locator(`.side-acts [data-side="${k}"]`)).toBeInViewport({ ratio: 1 });
        }
        // Nothing in the header is pushed past the window.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect((await page.locator('#btnTheme').boundingBox())!.x + (await page.locator('#btnTheme').boundingBox())!.width).toBeLessThanOrEqual(width);
        expect(app.errors).toEqual([]);
      });
    }
  });
}

// U3: a side tab's label is never cut mid-word, at the default panel width; U4: the status pill shows
// whole items only, dropping them from the right, with the whole line in its title.
for (const lang of ['en', 'zh-TW'] as const) {
  test.describe(`${lang} tabs and status`, () => {
    test.use({ fixture: 'upstream', lang });
    for (const width of [1440, 1180, 1100]) {
      test(`at ${width} px every side tab is whole and the status pill shows whole items only`, async ({ page, app }) => {
        await page.setViewportSize({ width, height: 900 });
        await open(page, app, 'prose');
        await expect(page.locator('#statBtn .upd')).toHaveCount(1);
        // Each tab: its text not cut inside the button, and the button not under Widen / Whole window.
        const acts = (await page.locator('.side-acts').boundingBox())!;
        const tabsBox = (await page.locator('.side .tabs').boundingBox())!;
        for (const t of await page.locator('.side .tab').all()) {
          const name = (await t.textContent())!.trim();
          expect(await t.evaluate(b => b.scrollWidth - b.clientWidth), name).toBeLessThanOrEqual(0);
          const b = (await t.boundingBox())!;
          expect(b.x, name).toBeGreaterThanOrEqual(tabsBox.x);
          expect(b.x + b.width, name).toBeLessThanOrEqual(acts.x + 0.5);
          if (['comments', 'changes'].includes((await t.getAttribute('data-tab'))!)) await expect(t.locator('.tc'), name).toBeVisible();
        }
        // The status pill: each item is either wholly inside it or wholly out of view; the title holds the line.
        const stat = page.locator('#statBtn');
        const cut = await stat.evaluate(btn => {
          const box = btn.getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(btn).paddingRight);
          const right = box.right - pad + 0.5;
          return [...btn.children].filter(c => {
            const r = c.getBoundingClientRect();
            const shown = r.top < box.bottom && r.bottom > box.top && r.left < box.right;
            return shown && r.right > right;
          }).map(c => c.textContent);
        });
        expect(cut, `${width}`).toEqual([]);
        const full = (await stat.textContent())!.replace(/\s+/g, ' ').trim();
        expect(await stat.getAttribute('title')).toContain(full);
        expect(app.errors).toEqual([]);
      });
    }
  });
}
