// The export modal against a real server on a temp copy of the fixture.
// Run: bunx playwright test tests/ui/export.spec.ts
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, open, test } from './app.ts';

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const text = (page: Page) => page.locator('#expText');

test('the export modal lists the v1 exports, copies the handoff and writes them all to design/<name>/export/', async ({ page, app }) => {
  await open(page, app, 'sequence');
  await page.keyboard.press('e');
  await expect(page.locator('.modal')).toBeVisible();
  await expect(page.locator('.mitem .fn')).toHaveText(['handoff.md', 'design.md', 'openapi.yaml', 'schema.dbml', 'changes.md', 'flow.mmd', 'sequence.mmd', 'Confluence']);
  await expect(page.locator('.mlist')).not.toContainText(/svg|png|html/i);
  await expect(page.locator('.mitem.star.active .fn')).toHaveText('handoff.md');

  // The handoff, as the server renders it.
  await expect(text(page)).toHaveValue(/^# 派工：咖啡手沖課程預約（設計 v1）/);
  const handoff = await text(page).inputValue();
  expect(handoff).toContain('- [ ] `POST /bookings`');
  await page.locator('#copyBtn').click();
  await expect(page.locator('#copyBtn')).toHaveText('已複製 ✓');
  expect(await clipboard(page)).toBe(handoff);
  // No handoff written yet: "changes only" is off.
  await expect(page.locator('#optT')).toBeDisabled();

  // Clean design.md, and with comments kept.
  await page.locator('[data-exp="design"]').click();
  await expect(text(page)).toHaveValue(/^# 咖啡手沖課程預約\n/);
  expect(await text(page).inputValue()).not.toContain('@id');
  await page.locator('.toggle').click();
  await expect(page.locator('#expFile')).toHaveText('design-with-comments.md');

  // A Mermaid block, without its id lines.
  await page.locator('[data-exp="sequence:booking"]').click();
  await expect(text(page)).toHaveValue(/^sequenceDiagram\n/);
  expect(await text(page).inputValue()).not.toContain('@id');

  await page.locator('[data-exp="openapi"]').click();
  await expect(text(page)).toHaveValue(/^openapi: 3\.1\.0/);

  // Write all: the files match what the modal showed, and the handoff version is recorded.
  await page.locator('#expAll').click();
  await expect(page.locator('.toast')).toContainText('design/coffee/export/');
  const out = join(app.dir, 'export');
  expect(readFileSync(join(out, 'handoff.md'), 'utf8')).toBe(handoff);
  for (const f of ['design.md', 'design-with-comments.md', 'openapi.yaml', 'schema.dbml', 'changes.md']) expect(existsSync(join(out, f))).toBe(true);

  // Now "changes only" counts from v1.
  await page.locator('[data-exp="handoff"]').click();
  await expect(page.locator('.toggle')).toContainText('（v1）');
  await page.locator('.toggle').click();
  await expect(page.locator('#expFile')).toHaveText('handoff-delta.md');
  await expect(text(page)).toHaveValue(/自 v1 以來沒有改動/);

  await page.keyboard.press('Escape');
  await expect(page.locator('.modal')).toHaveCount(0);
  expect(app.errors).toEqual([]);
  expect(app.external).toEqual([]);
});

test('the page for Confluence is copied as rich text, with every diagram as a picture', async ({ page, app }) => {
  app.write(`${app.md()}\n\`\`\`mermaid\nflowchart LR\n  a["One<br/>two"] --> b{"Three?"}\n\`\`\`\n\n\`\`\`mermaid\nnot a diagram\n\`\`\`\n`);
  await open(page, app, 'flow');
  await page.keyboard.press('e');
  await page.locator('[data-exp="confluence"]').click();
  const copy = page.locator('#copyPage');
  await expect(copy).toBeEnabled({ timeout: 20_000 });
  await copy.click();
  await expect(copy).toHaveText('已複製 ✓');
  const got = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const doc = new DOMParser().parseFromString(await (await item!.getType('text/html')).text(), 'text/html');
    const sizes = [];
    for (const i of doc.querySelectorAll('img')) {
      const img = new Image();
      img.src = i.src;
      await img.decode();
      // Drawn at twice the width it is shown at, never larger: a big page of pictures is what a paste cuts off.
      sizes.push(img.naturalWidth > 100 && img.naturalHeight > 50 && img.naturalWidth <= 2 * Number(i.getAttribute('width')) + 1);
    }
    return { title: doc.querySelector('h1')?.textContent, sizes, tables: doc.querySelectorAll('table').length, text: doc.body.textContent!, classes: doc.querySelectorAll('[class],[data-eid]').length };
  });
  expect(got.title).toBe('咖啡手沖課程預約');
  // Flow, sequence, ER and the document's own diagram.
  expect(got.sizes).toEqual([true, true, true, true]);
  expect(got.tables).toBeGreaterThan(0);
  expect(got.text).toContain('POST /bookings');
  // ER also as a table of the fields of each table, keys and where a foreign key points.
  expect(got.text).toMatch(/starts_at\s*timestamp/);
  expect(got.text).toMatch(/class_id\s*int\s*FK → classes\.id/);
  // One that cannot be drawn stays as its source; nothing of Specfit's own markup goes along.
  expect(got.text).toContain('not a diagram');
  expect(got.classes).toBe(0);

  await page.locator('[data-pic]').first().click();
  await expect(page.locator('[data-pic]').first()).toHaveText('已複製 ✓');
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0]!.types)).toContain('image/png');
  expect(app.external).toEqual([]);
  expect(app.errors).toEqual([]);
});
