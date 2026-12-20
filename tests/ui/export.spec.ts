// The export modal against a real server on a temp copy of the fixture.
// Run: bunx playwright test tests/ui/export.spec.ts
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { doc, expect, open, test } from './app.ts';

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

test('the page for Confluence is copied as rich text with a marked place per diagram, and each diagram is HTML for a macro', async ({ page, app }) => {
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
    return {
      title: doc.querySelector('h1')?.textContent,
      imgs: doc.querySelectorAll('img,svg').length,
      marks: [...doc.querySelectorAll('strong')].map(e => e.textContent!).filter(t => t.startsWith('【圖')),
      tables: doc.querySelectorAll('table').length,
      text: doc.body.textContent!,
      classes: doc.querySelectorAll('[class],[data-eid]').length,
    };
  });
  expect(got.title).toBe('咖啡手沖課程預約');
  // Confluence drops a pasted page's pictures: none goes along, each has its marked place instead.
  expect(got.imgs).toBe(0);
  // Flow, sequence, ER and the document's own diagram.
  expect(got.marks).toEqual([expect.stringMatching(/^【圖 1 · 流程 · user-booking：在這裡插入 HTML macro，貼上它的碼，高度設 \d+ px】$/), expect.stringContaining('圖 2 · Sequence'), expect.stringContaining('圖 3 · ER'), expect.stringMatching(/^【圖 4：/)]);
  expect(got.tables).toBeGreaterThan(0);
  expect(got.text).toContain('POST /bookings');
  expect(got.text).toMatch(/starts_at\s*timestamp/);
  expect(got.text).toMatch(/class_id\s*int\s*FK → classes\.id/);
  // One that cannot be drawn stays as its source; nothing of Specfit's own markup goes along.
  expect(got.text).toContain('not a diagram');
  expect(got.classes).toBe(0);

  // Each diagram's HTML: one SVG with nothing outside it, small, and it draws.
  const codes = page.locator('[data-code]');
  await expect(codes).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    await codes.nth(i).click();
    await expect(codes.nth(i)).toHaveText('已複製 ✓');
    const code = await page.evaluate(async () => (await (await (await navigator.clipboard.read())[0]!.getType('text/plain')).text()));
    expect(code).toMatch(/^<div style="overflow:hidden"><svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(code.replace(/xmlns(:\w+)?="[^"]*"/g, '')).not.toMatch(/https?:|<image|<script|<foreignObject|class="|data-eid/);
    expect(code.length).toBeLessThan(100_000);
    const size = await page.evaluate(async c => {
      const svg = new DOMParser().parseFromString(c, 'text/html').querySelector('svg')!;
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
      await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight, texts: svg.querySelectorAll('text').length };
    }, code);
    expect(size.w).toBeGreaterThan(100);
    expect(size.w).toBeLessThanOrEqual(760);
    expect(size.texts).toBeGreaterThan(0);
    // The height the page asks for the macro: the picture's own, and the frame's margin.
    const asked = Number(/高度 (\d+) px/.exec((await page.locator('.cf-pic').nth(i).textContent())!)![1]);
    expect(asked - size.h).toBe(32);
  }
  // The preview shows each diagram where its mark is.
  await expect(page.frameLocator('#cfPage').locator('svg')).toHaveCount(4);

  await page.locator('[data-pic]').first().click();
  await expect(page.locator('[data-pic]').first()).toHaveText('已複製 ✓');
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0]!.types)).toContain('image/png');
  expect(app.external).toEqual([]);
  expect(app.errors).toEqual([]);
});

test('the Confluence export lists Source · design.md last, 64 px high', async ({ page, app }) => {
  await open(page, app, 'flow');
  await page.keyboard.press('e');
  await page.locator('[data-exp="confluence"]').click();
  await expect(page.locator('#copyPage')).toBeEnabled({ timeout: 20_000 });
  const rows = page.locator('#cfPics .cf-pic');
  const last = rows.last();
  await expect(last).toContainText('Source · design.md');
  await expect(last).toContainText('高度 64 px');
  await expect(last.locator('[data-pic]')).toHaveCount(0);
  await expect(last.locator('[data-source]')).toHaveText('複製 HTML');
});

test('the source macro\'s HTML reads back to the design, without its comments', async ({ page, app }) => {
  const clean = app.md();
  app.write(clean.replace('<!-- @id p-goal -->\n', '<!-- @id p-goal -->\n').replace(/(<!-- @id p-goal -->\n[^\n]+\n)/, '$1<!-- @sf-comment id=c1 target="prose:doc#p-goal" at=2026-12-16T10:00 status=open -->要再想想<!-- /@sf-comment -->\n'));
  expect(app.md()).toContain('@sf-comment');
  await open(page, app, 'flow');
  await page.keyboard.press('e');
  await page.locator('[data-exp="confluence"]').click();
  await expect(page.locator('#copyPage')).toBeEnabled({ timeout: 20_000 });
  await page.locator('[data-source]').click();
  await expect(page.locator('[data-source]')).toHaveText('已複製 ✓');
  const code = await page.evaluate(async () => (await (await (await navigator.clipboard.read())[0]!.getType('text/plain')).text()));
  const { specfitSource } = await import('../../src/source-macro.ts');
  const v = (await doc(app)).version;
  const got = specfitSource(code)!;
  expect(got.md).toBe(clean);
  expect(got.version).toBe(v);
  expect(got.name).toMatch(/\S/);
});

test('the copied page ends with the footer line', async ({ page, app }) => {
  await open(page, app, 'flow');
  await page.keyboard.press('e');
  await page.locator('[data-exp="confluence"]').click();
  await expect(page.locator('#copyPage')).toBeEnabled({ timeout: 20_000 });
  await page.locator('#copyPage').click();
  await expect(page.locator('#copyPage')).toHaveText('已複製 ✓');
  const html = await page.evaluate(async () => (await (await (await navigator.clipboard.read())[0]!.getType('text/html')).text()));
  const { specfitSource } = await import('../../src/source-macro.ts');
  const v = (await doc(app)).version;
  expect(html.trimEnd()).toMatch(new RegExp(`<p>Specfit design · [^<·]+ · version ${v}</p>(</body>)?(</html>)?$`));
  expect(specfitSource(html)).toMatchObject({ version: v, md: null });
});
