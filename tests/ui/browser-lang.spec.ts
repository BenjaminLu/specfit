// Spec C5: with no choice made, the page follows the browser's language; any other than
// English or Chinese is English. Order: ?lang=, the choice kept in the browser, a lang
// written in a specfit.json, the browser. Run: bunx playwright test tests/ui/browser-lang.spec.ts
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './app.ts';

const home = { designs: ['Designs', '設計', '设计'] } as const;
const cases: [string, number][] = [
  ['en-US', 0],
  ['fr-FR', 0],
  ['ja-JP', 0],
  ['zh-TW', 1],
  ['zh-HK', 1],
  ['zh-MO', 1],
  ['zh-Hant', 1],
  ['zh-CN', 2],
  ['zh-Hans', 2],
  ['zh-SG', 2],
  ['zh', 2],
];

for (const [locale, i] of cases) {
  test.describe(`browser ${locale}`, () => {
    test.use({ fixture: 'home', locale });
    test(`home page and design page open in ${['English', 'Traditional', 'Simplified'][i]}`, async ({ page, app }) => {
      await page.goto(app.url);
      await expect(page.locator('.hm-head h1')).toHaveText(home.designs[i]!);
      await page.goto(`${app.url}d/coffee/`);
      await expect(page.locator('#btnExport')).toContainText(['Export', '匯出', '汇出'][i]!);
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(['en', 'zh-TW', 'zh-CN'][i]!);
    });
  });
}

test.describe('the order', () => {
  test.use({ fixture: 'home', locale: 'zh-TW' });

  test('?lang= beats the kept choice, which beats specfit.json, which beats the browser', async ({ page, app }) => {
    await page.goto(app.url);
    await expect(page.locator('.hm-head h1')).toHaveText('設計'); // the browser
    writeFileSync(join(app.dir, '..', 'specfit.json'), JSON.stringify({ lang: 'en' }));
    await page.goto(app.url);
    await expect(page.locator('.hm-head h1')).toHaveText('Designs'); // a lang actually written
    await page.evaluate(() => localStorage.setItem('sf-lang', 'zh-CN'));
    await page.goto(app.url);
    await expect(page.locator('.hm-head h1')).toHaveText('设计'); // the kept choice
    await page.goto(`${app.url}?lang=en`);
    await expect(page.locator('.hm-head h1')).toHaveText('Designs'); // the address
  });

  test('a specfit.json without a lang does not count as one', async ({ page, app }) => {
    writeFileSync(join(app.dir, '..', 'specfit.json'), JSON.stringify({ agent: { command: ['claude'] } }));
    await page.goto(`${app.url}d/coffee/`);
    await expect(page.locator('#btnExport')).toContainText('匯出');
  });
});

test.describe('Discuss follows the page', () => {
  test.use({ locale: 'en-US' });
  test('an English browser and no specfit.json: the questions come in English', async ({ page, app }) => {
    await page.goto(app.url);
    await page.locator('#btnExport').waitFor();
    await page.keyboard.press('d');
    await page.locator('[data-disc="start"]').click();
    await expect(page.locator('.dq[data-q="race"]')).toContainText('Two people go for the last seat at once');
  });
});

test.describe('only the page follows the browser', () => {
  test.use({ fixture: 'home', locale: 'en-US' });
  test('the agent language default stays zh-TW', async ({ page, app }) => {
    await page.goto(`${app.url}d/coffee/`);
    await expect(page.locator('#btnExport')).toContainText('Export');
    const d = (await (await fetch(`${app.url}d/coffee/api/doc`)).json()) as { config: { lang: string } };
    expect(d.config.lang).toBe('zh-TW');
  });
});
