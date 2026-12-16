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
  await expect(page.locator('.mitem .fn')).toHaveText(['handoff.md', 'design.md', 'openapi.yaml', 'schema.dbml', 'changes.md', 'flow.mmd', 'sequence.mmd']);
  await expect(page.locator('.mlist')).not.toContainText(/svg|png|html|confluence/i);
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
