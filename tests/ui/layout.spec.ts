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

/** The status pill's items that are shown but cut at its right edge. */
const cutItems = (page: import('@playwright/test').Page) =>
  page.locator('#statBtn').evaluate(btn => {
    const box = btn.getBoundingClientRect();
    const right = box.right - parseFloat(getComputedStyle(btn).paddingRight) + 0.5;
    return [...btn.children].filter(c => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.right > right;
    }).map(c => c.textContent);
  });

// Round 3 U2: between 861 and 1100 px the status pill sits beside the title, never over it, and the title
// keeps about 6 characters.
for (const lang of ['en', 'zh-TW'] as const) {
  test.describe(`${lang} narrow header`, () => {
    test.use({ fixture: 'upstream', lang });
    for (const width of [861, 960, 1024, 1100]) {
      test(`at ${width} px the status pill does not cover the title, which shows at least 6 characters`, async ({ page, app }) => {
        app.write(app.md().replace(/^# .*$/m, '# Pour-over coffee class booking'));
        await page.setViewportSize({ width, height: 900 });
        await open(page, app, 'prose');
        await expect(page.locator('#statBtn')).toBeVisible();
        // The pill settles once its observer has fitted it: wait for that, under load too.
        await expect
          .poll(async () => {
            // The status is drawn again as the page settles: a moment with no pill reads as not yet.
            const title = await page.locator('#docTitle').boundingBox();
            const status = await page.locator('#statBtn').boundingBox();
            return title && status ? title.x + title.width - status.x : Infinity;
          }, { message: `${width}` })
          .toBeLessThanOrEqual(0.5);
        const room = await page.locator('#docTitle').evaluate(el => {
          const c = document.createElement('canvas').getContext('2d')!;
          c.font = getComputedStyle(el).font;
          return { has: el.clientWidth, needs: Math.floor(c.measureText((el.textContent ?? '').slice(0, 6)).width) };
        });
        expect(room.has, JSON.stringify(room)).toBeGreaterThanOrEqual(room.needs);
        await expect.poll(() => cutItems(page)).toEqual([]);
        expect(app.errors).toEqual([]);
      });
    }
  });
}

// Round 3: leaving Whole window, the status pill fits its items again (it was measured while hidden).
test.describe('after Whole window', () => {
  test.use({ fixture: 'upstream', lang: 'en' });
  test('the status pill shows whole items only once the header is back', async ({ page, app }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    await open(page, app, 'prose');
    await page.keyboard.press('f');
    await expect(page.locator('.top')).toBeHidden();
    const t = await page.locator('[data-eid]').first().getAttribute('data-eid');
    expect(await page.evaluate(async t => (await fetch('api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: t, text: 'a comment here' }) })).status, t)).toBeLessThan(300);
    await expect(page.locator('#statBtn')).toContainText('1 comment');
    await page.keyboard.press('Escape');
    await expect(page.locator('.top')).toBeVisible();
    await expect.poll(() => cutItems(page)).toEqual([]);
    expect(app.errors).toEqual([]);
  });
});

// Round 3: the coach strip wraps rather than running its words into each other.
for (const lang of ['en', 'zh-TW'] as const) {
  test.describe(`${lang} coach`, () => {
    test.use({ fixture: 'upstream', lang });
    for (const width of [861, 960, 1100, 1200]) {
      for (const kind of ['upstream', 'first'] as const) {
        test(`at ${width} px the ${kind} coach strip's parts do not overlap`, async ({ page, app }) => {
          if (kind === 'first') await page.addInitScript(() => localStorage.setItem('sf-hint-upstream', 'off'));
          await page.setViewportSize({ width, height: 900 });
          await open(page, app, 'prose');
          const coach = page.locator('#coach');
          await expect(coach).toBeVisible();
          const bad = await coach.evaluate(c => {
            const box = c.getBoundingClientRect();
            // Line by line: a step that wraps has one box per line.
            const parts = [...c.querySelectorAll<HTMLElement>('.lead, .step, button')].flatMap(e => [...e.getClientRects()].filter(r => r.width > 0).map(r => ({ t: e.textContent, r })));
            const out: string[] = [];
            for (const p of parts) if (p.r.right > box.right + 0.5 || p.r.left < box.left - 0.5) out.push(`outside: ${p.t}`);
            for (let i = 0; i < parts.length; i++)
              for (let j = i + 1; j < parts.length; j++) {
                if (parts[i]!.t === parts[j]!.t) continue;
                const a = parts[i]!.r, b = parts[j]!.r;
                if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${parts[i]!.t} × ${parts[j]!.t}`);
              }
            return out;
          });
          expect(bad).toEqual([]);
          expect(app.errors).toEqual([]);
        });
      }
    }
  });
}
