// Import a document on the page (spec §5.2): drop a file on an empty design, or paste its
// text. The agent stage is tests/fake-agent.ts (FAKE_AGENT=import); the real Claude Code
// never runs here.
// Run: bunx playwright test tests/ui/import.spec.ts
import type { Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { el, expect, setPages, test, useFake } from './app.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const exportHtml = readFileSync(join(here, '../../fixtures/import/confluence-export.html'), 'utf8');

/** Drops a file on the page the way a browser does: dragover, then drop, with the file in the DataTransfer. */
async function drop(page: Page, name: string, text: string, type: string) {
  const dt = await page.evaluateHandle(
    ([name, text, type]) => {
      const d = new DataTransfer();
      d.items.add(new File([text], name, { type }));
      return d;
    },
    [name, text, type] as const,
  );
  await page.dispatchEvent('#panes', 'dragover', { dataTransfer: dt });
  await page.dispatchEvent('#panes', 'drop', { dataTransfer: dt });
}

const strip = (page: Page) => page.locator('#status .agent');

test.describe('an empty design', () => {
  test.use({ fixture: 'empty' });

  test('dropping a .html on the empty page imports it and opens it', async ({ page, app }) => {
    useFake(app, 'import', { FAKE_STEP: '700' });
    await page.goto(app.url);
    // With nothing to draw yet, the page opens on the prose view and offers the import.
    await expect(page.locator('.pane.show #importZone')).toBeVisible();
    await expect(page.locator('#importZone')).toContainText('從手上的文件開始');
    await page.locator('[data-ikind=design]').click();

    // An image in the document must never be fetched: it stays a reference in the text.
    const hostile = exportHtml.replace('</body>', '<p><img src="http://192.0.2.1/pixel.png" onerror="fetch(\'http://192.0.2.1/x\')" alt="外部圖"></p><script>fetch("http://192.0.2.1/s")</script></body>');
    await drop(page, 'export.html', hostile, 'text/html');

    await expect(strip(page)).toContainText('agent 正在把 export.html 畫成圖');
    await expect(page.locator('#editPill')).toBeVisible();
    // The converted text shows at once; the panel is gone while the agent works.
    await expect(page.locator('.pane.show .ph', { hasText: '使用者流程' })).toBeVisible();
    await expect(page.locator('#importZone')).toHaveCount(0);
    await expect(page.locator('#btnApply')).toBeDisabled();

    await expect(strip(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator('.toast').last()).toContainText('匯入完成 · 2 則待確認');
    // The four blocks are chips in the prose, and their views draw.
    await expect(page.locator('.pane.show .chip')).toHaveCount(4);
    await page.keyboard.press('4');
    await expect(el(page, 'erd:core#bookings')).toBeVisible();
    await page.keyboard.press('5');
    await expect(el(page, 'openapi:api#postBookings')).toBeVisible();
    // The "to confirm" questions wait in Discuss, and are no comments to apply.
    await expect(page.locator('.side .tab[data-tab="discuss"]')).toHaveClass(/on|active/);
    await expect(page.locator('#tcDiscuss')).toHaveText('2');
    await expect(page.locator('#tcComments')).toHaveText('0');
    await expect(page.locator('#applyCount')).toHaveText('');
    await page.locator('.side .tab[data-tab="comments"]').click();
    await page.getByText('看有哪些問題').click();
    await expect(page.locator('#sideBody')).toContainText('名額滿了回哪個狀態碼？');

    expect(readFileSync(join(app.dir, 'source', 'export.html'), 'utf8')).toBe(hostile);
    expect(app.md()).toContain('![外部圖](http://192.0.2.1/pixel.png)');
    expect(app.md()).not.toContain('<script');
    expect(app.external).toEqual([]);
    expect(app.errors).toEqual([]);
  });

  test('R5 a Confluence address in the import panel is read and imported, and the page followed from the version read', async ({ page, app }) => {
    useFake(app, 'import');
    const url = 'https://acme.atlassian.net/wiki/spaces/ENG/pages/555/Booking';
    setPages(app, { [url]: 4 });
    await page.goto(app.url);
    await page.locator('[data-ikind=design]').click();
    await expect(page.locator('#importAddr')).toHaveAttribute('placeholder', '…或貼上 Confluence 頁面的網址');
    // Not a Confluence page: said in the panel, nothing made.
    await page.locator('#importAddr').fill('https://example.com/doc');
    await page.locator('#importAddrGo').click();
    await expect(page.locator('#importMsg')).toContainText('沒有匯入');
    await page.locator('#importAddr').fill(url);
    await page.locator('#importAddrGo').click();
    await expect(page.locator('.toast').last()).toContainText('匯入完成', { timeout: 20_000 });
    expect(existsSync(join(app.dir, 'source', 'confluence-555-v4.html'))).toBe(true);
    const local = JSON.parse(readFileSync(join(app.dir, '.local.json'), 'utf8')) as { refs: { url: string; seen?: { version: number } }[] };
    expect(local.refs.find(r => r.url === url)?.seen?.version).toBe(4);
    // The one refusal, of the address that is not a Confluence page, is all the console says.
    expect(app.errors).toEqual([expect.stringContaining('415')]);
  });

  test('N3 N4 while a page is read for an import, Read the page and Enter are off, and a hidden page keeps listening', async ({ page, app }) => {
    useFake(app, 'import');
    const url = 'https://acme.atlassian.net/wiki/spaces/ENG/pages/556/Rules';
    setPages(app, { [url]: 2, delay: 1500 });
    let posts = 0;
    page.on('request', r => void (r.url().endsWith('/api/import') && r.method() === 'POST' && posts++));
    await page.goto(app.url);
    await page.locator('[data-ikind=design]').click();
    await page.locator('#importAddr').fill(url);
    await page.locator('#importAddrGo').click();
    await expect(page.locator('#importAddrGo')).toBeDisabled();
    await expect(page.locator('#importAddr')).toBeDisabled();
    await page.locator('#importAddr').press('Enter').catch(() => {});
    // Hidden while the page is read: the stream stays, so the round and its end are heard without coming back.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('.toast').last()).toContainText('匯入完成', { timeout: 20_000 });
    expect(posts).toBe(1);
    expect(app.errors).toEqual([]);
  });

  test('R5 an import whose agent stage failed offers to run it again from the document it kept', async ({ page, app }) => {
    useFake(app, 'crash');
    await page.goto(app.url);
    await page.locator('[data-ikind=design]').click();
    await drop(page, 'rules.md', '# 預約規則\n\n一堂課最多八人。\n', 'text/markdown');
    await expect(page.locator('#applyMsg')).toContainText('按「重新匯入」再試一次', { timeout: 20_000 });
    // The panel names the document kept, and runs the agent stage on it again.
    await expect(page.locator('#importAgain')).toBeVisible();
    await expect(page.locator('#importZone')).toContainText('rules.md 已經放進來，但還沒畫成圖。');
    // Reloaded, the page still offers it: nothing is held in the tab.
    await page.reload();
    await expect(page.locator('#importAgain')).toHaveText('重新匯入');
    useFake(app, 'import');
    await page.locator('#importAgain').click();
    await expect(page.locator('.toast').last()).toContainText('匯入完成', { timeout: 20_000 });
    await expect(page.locator('.pane.show .chip')).toHaveCount(4);
    await expect(page.locator('#importAgain')).toHaveCount(0);
    expect(app.errors).toEqual([]);
  });

  test('a file dropped with PRD chosen (the default) is kept as a PRD: the title only, and no agent', async ({ page, app }) => {
    useFake(app, 'crash');
    await page.goto(app.url);
    await expect(page.locator('[data-ikind].on')).toHaveAttribute('data-ikind', 'prd');
    await drop(page, 'prd.md', '# 團體預約\n\n一次最多六人。\n', 'text/markdown');
    await expect.poll(() => existsSync(join(app.dir, 'prd.json'))).toBe(true);
    expect(app.md().trim()).toBe('# 團體預約');
    expect(app.errors).toEqual([]);
  });

  test('a .docx is not imported: the page says it is not supported yet and to paste the text', async ({ page, app }) => {
    useFake(app, 'import');
    await page.goto(app.url);
    await drop(page, 'prd.docx', 'PK', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    await expect(page.locator('#importMsg')).toContainText('Word 檔（.docx、.doc）還不支援');
    await expect(page.locator('#importMsg')).toContainText('貼在這裡');
    expect(app.md()).toBe('# coffee\n');
    expect(existsSync(join(app.dir, 'source'))).toBe(false);
  });

  test('pasted rich text goes in as HTML', async ({ page, app }) => {
    useFake(app, 'import');
    await page.goto(app.url);
    // A paste with HTML on the clipboard (the browser then puts its plain text in the box).
    await expect(page.locator('#importPaste')).toBeVisible();
    await page.locator('[data-ikind=design]').click();
    // Found inside the call: the prose view may have been redrawn since the locator found it.
    await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('#importPaste')!;
      const d = new DataTransfer();
      d.setData('text/html', '<h2>貼上的需求</h2><table><tr><th>編號</th><th>需求</th></tr><tr><td>R1</td><td>列出課程</td></tr></table>');
      d.setData('text/plain', '貼上的需求\n編號 需求\nR1 列出課程');
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true }));
      ta.value = '貼上的需求\n編號 需求\nR1 列出課程';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.locator('#importGo').click();
    await expect(page.locator('.toast').last()).toContainText('匯入完成', { timeout: 20_000 });
    await expect(page.locator('.pane.show .chip')).toHaveCount(4);
    expect(readFileSync(join(app.dir, 'source', 'pasted.html'), 'utf8')).toContain('<table>');
    expect(app.md()).toContain('| 編號 | 需求 |');
    expect(app.errors).toEqual([]);
  });
});

test('a design with diagrams offers no import, and a dropped file is not imported', async ({ page, app }) => {
  useFake(app, 'import');
  await page.goto(`${app.url}#prose`);
  await expect(page.locator('.pane.show .chip').first()).toBeVisible();
  await expect(page.locator('#importZone')).toHaveCount(0);
  const before = app.md();
  await drop(page, 'export.html', exportHtml, 'text/html');
  await expect(page.locator('.toast').last()).toContainText('specfit import');
  expect(app.md()).toBe(before);
  expect(existsSync(join(app.dir, 'source'))).toBe(false);
});

test('elements derived from existing code are grey, with a legend entry', async ({ page, app }) => {
  await page.goto(`${app.url}#er`);
  await expect(el(page, 'erd:core#bookings')).toBeVisible();
  await expect(page.locator('#lgFrom')).toBeHidden();
  app.write(app.md().replace('Table bookings {', "Table bookings [note: 'from: db/schema.sql'] {"));
  await expect(el(page, 'erd:core#bookings')).toHaveClass(/from-code/);
  await expect(el(page, 'erd:core#classes')).not.toHaveClass(/from-code/);
  await expect(page.locator('#lgFrom')).toBeVisible();
  expect(app.errors).toEqual([]);
});
