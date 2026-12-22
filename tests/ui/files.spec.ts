// The tree under Document: design.md, the reference pages and the design's own files in folders; folders open
// and close and stay so; a node is shown read-only in the middle; files and folders are dropped in, refused
// ones are named with the reason; a file is removed to the trash. Run: bunx playwright test tests/ui/files.spec.ts
import type { Page } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, open, setIssues, test, type App } from './app.ts';

test.use({ fixture: 'upstream' });

/** Files under the design's files/, written before the page opens. */
function files(app: App, list: Record<string, string>) {
  for (const [path, text] of Object.entries(list)) {
    const at = join(app.dir, 'files', path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  }
}

const node = (page: Page, name: string) => page.locator('#ftree .fnode').filter({ has: page.locator('.fn', { hasText: new RegExp(`^${name.replace(/[.]/g, '\\.')}$`) }) });

/** A drop on `target` of files named by their relative paths; `big` names one over 20 MB. */
async function drop(page: Page, target: string, paths: string[], big: string[] = []) {
  await page.evaluate(
    ({ target, paths, big }) => {
      const dt = new DataTransfer();
      for (const p of paths) dt.items.add(new File(['hello ' + p], p, { type: 'text/plain' }));
      for (const p of big) dt.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 10)], p));
      const el = document.querySelector(target)!;
      el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    { target, paths, big },
  );
}

test('the tree lists design.md, reference pages and files in folders', async ({ page, app }) => {
  files(app, { 'notes/brand-copy.md': '# Brand\n', 'legacy-specs/booking-v1.md': 'v1', 'error-codes.xlsx': 'x' });
  await open(page, app, 'prose');
  const tree = page.locator('#rail #ftree');
  await expect(tree).toBeVisible();
  // Top level: design.md with its version, then the two folders, then the add row.
  // The check run on opening may write the References section as a version.
  await expect(node(page, 'design.md').locator('.fv')).toHaveText(/^v\d+$/);
  await expect(node(page, 'design.md')).toHaveClass(/\bon\b/);
  await expect(tree.locator(':scope > .fdir > .fhead .fn')).toHaveText(['參考', '檔案']);
  await expect(tree.locator(':scope > .fdir > .fhead .fc')).toHaveText(['4', '3']);
  // References by where they live, each group with its host.
  await expect(tree.locator('[data-dir="refs"] + .fkids > .fdir > .fhead .fn')).toHaveText(['Confluenceacme.atlassian.net', 'Figmafigma.com']);
  await expect(node(page, 'Coffee class booking').locator('.fk')).toHaveText('PRD');
  await expect(node(page, 'Coffee class booking').locator('.fv')).toHaveText('v9');
  await expect(node(page, 'coffee-api').locator('.fk')).toHaveText('Design');
  await expect(node(page, 'coffee-api').locator('.fv.upd')).toHaveText('→v16');
  await expect(node(page, 'coffee-api').locator('.fv.upd')).toHaveAttribute('title', '你用的是 v14，Confluence 上現在是 v16');
  await expect(node(page, 'Booking error codes')).toHaveClass(/\boff\b/);
  // Files: folders first, then files; a folder says how many it holds.
  const kids = tree.locator('[data-dir="files"] + .fkids');
  await expect(kids.locator(':scope > .fdir > .fhead .fn')).toHaveText(['legacy-specs', 'notes']);
  await expect(kids.locator(':scope > .fnode .fn')).toHaveText(['error-codes.xlsx']);
  await expect(page.locator('[data-dir="files/notes"] .fc')).toHaveText('1');
  await expect(tree.locator('.fadd')).toHaveText('＋ 加檔案');
  await expect(tree.locator('.fadd')).toHaveAttribute('title', '也可以把檔案或整個資料夾直接拖到這裡');
  // Each node's ⋯ has the items of its kind.
  await node(page, 'coffee-api').locator('.fm').click();
  await expect(page.locator('#ftree .fmenu .vt')).toHaveText(['檢視改動', '不再追蹤', '在 Confluence 打開', '移除']);
  await expect(page.locator('#ftree .fmenu .vw')).toHaveText(['v14 → v16，影響到的地方變成待確認', '停在 v14']);
  await page.locator('[data-dir="files/notes"] .fm').click();
  await expect(page.locator('#ftree .fmenu .vt')).toHaveText(['加檔案到這裡', '重新命名', '移除整個資料夾']);
  await page.locator('[data-dir="files"]').click();
  await expect(page.locator('#ftree .fmenu')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('a folder opens and closes and stays so after reload', async ({ page, app }) => {
  files(app, { 'notes/brand-copy.md': '# Brand\n' });
  await open(page, app, 'prose');
  await expect(node(page, 'brand-copy.md')).toBeHidden();
  await page.locator('[data-dir="files/notes"]').click();
  await expect(node(page, 'brand-copy.md')).toBeVisible();
  await expect(page.locator('[data-dir="files/notes"]')).toHaveAttribute('aria-expanded', 'true');
  await page.locator('[data-dir="refs"]').click();
  await expect(node(page, 'Coffee class booking')).toBeHidden();
  await page.reload();
  await expect(node(page, 'brand-copy.md')).toBeVisible();
  await expect(node(page, 'Coffee class booking')).toBeHidden();
  await page.locator('[data-dir="files/notes"]').click();
  await expect(node(page, 'brand-copy.md')).toBeHidden();
  expect(app.errors).toEqual([]);
});

test('clicking a PRD shows it read-only', async ({ page, app }) => {
  files(app, { 'notes/brand-copy.md': '# Brand copy\n\nSay **coffee**.\n', 'error-codes.xlsx': 'binary' });
  await open(page, app, 'prose');
  await node(page, 'Coffee class booking').click();
  await expect(node(page, 'Coffee class booking')).toHaveClass(/\bon\b/);
  await expect(node(page, 'design.md')).not.toHaveClass(/\bon\b/);
  const pane = page.locator('.pane.show .content');
  await expect(pane.locator('.ro-bar')).toContainText('唯讀 · 從 Confluence 讀進來的 v9');
  await expect(pane.locator('.ro-bar [data-ro-open]')).toHaveText('在 Confluence 打開');
  await expect(pane.locator('h1')).toHaveText('Page 2001');
  await expect(page.locator('#viewTitle')).toHaveText('PRD');
  await expect(page.locator('#viewBlock')).toHaveText('Coffee class booking · Confluence v9');
  // A text file: its name and when it was added; a file that is not text: its size and Download.
  await page.locator('[data-dir="files/notes"]').click();
  await node(page, 'brand-copy.md').click();
  await expect(pane.locator('.ro-bar')).toContainText(/唯讀 · brand-copy\.md · .+ 加入/);
  await expect(pane.locator('h1')).toHaveText('Brand copy');
  await node(page, 'error-codes.xlsx').click();
  await expect(pane.locator('.ro-bar')).toContainText('error-codes.xlsx · 6 B');
  await expect(pane.locator('.ro-bar a[download]')).toHaveText('下載');
  await expect(pane.locator('.ro-bar a[download]')).toHaveAttribute('href', 'api/files/raw?path=error-codes.xlsx');
  // design.md, or Document in the rail, is the document again.
  await node(page, 'design.md').click();
  await expect(pane.locator('.ro-bar')).toHaveCount(0);
  await expect(page.locator('#viewTitle')).toHaveText('原文');
  expect(app.errors).toEqual([]);
});

test('dropping a folder adds its files in place', async ({ page, app }) => {
  files(app, { 'notes/brand-copy.md': '# Brand\n' });
  await open(page, app, 'prose');
  // While dragging: the tree outlined, the folder under the pointer marked, and where the drop goes.
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'meeting-notes.md'));
    document.querySelector('[data-dir="files/notes"]')!.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#ftree')).toHaveClass(/\bdrop\b/);
  await expect(page.locator('[data-dir="files/notes"]')).toHaveClass(/\btarget\b/);
  await expect(page.locator('#ftree .fadd')).toHaveText('放開，加入 meeting-notes.md 到 notes/');
  await drop(page, '[data-dir="files/notes"]', ['minutes/2026-12.md', 'minutes/old/2026-11.md']);
  await expect(page.locator('#ftree')).not.toHaveClass(/\bdrop\b/);
  await expect(node(page, '2026-12.md')).toBeVisible();
  expect(existsSync(join(app.dir, 'files/notes/minutes/2026-12.md'))).toBe(true);
  expect(existsSync(join(app.dir, 'files/notes/minutes/old/2026-11.md'))).toBe(true);
  await expect(node(page, '2026-12.md').locator('.fnew')).toHaveText('新加');
  await expect(page.locator('[data-dir="files/notes"] .fc')).toHaveText('3');
  // Dropped anywhere else in the tree: at the top of Files.
  await drop(page, '#ftree .fadd', ['loose.md']);
  await expect(node(page, 'loose.md')).toBeVisible();
  expect(existsSync(join(app.dir, 'files/loose.md'))).toBe(true);
  expect(app.errors).toEqual([]);
});

test('a 3 MB file dropped into the tree is added', async ({ page, app }) => {
  await open(page, app, 'prose');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(3 * 1024 * 1024).fill(120)], 'three.txt', { type: 'text/plain' }));
    const el = document.querySelector('[data-dir="files"]')!;
    el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(node(page, 'three.txt')).toBeVisible();
  expect(existsSync(join(app.dir, 'files/three.txt'))).toBe(true);
});

test('a refused file is named with its reason', async ({ page, app }) => {
  await open(page, app, 'prose');
  const posts: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/api/files')) posts.push(r.url());
  });
  await drop(page, '[data-dir="files"]', ['ok.md', '.env'], ['huge.bin']);
  await expect(page.locator('.toast').filter({ hasText: '沒有加入' })).toContainText('huge.bin（大於 20 MB）');
  // The server's reasons, in the page's language; the list stays long enough to read.
  await expect(page.locator('.toast').filter({ hasText: '沒有加入' })).toContainText('.env（檔名看起來像資料或機密）');
  await expect(node(page, 'ok.md')).toBeVisible();
  await page.waitForTimeout(4000);
  await expect(page.locator('.toast').filter({ hasText: '沒有加入' })).toBeVisible();
  expect(existsSync(join(app.dir, 'files/huge.bin'))).toBe(false);
  // The big one never left the page.
  expect(posts).toHaveLength(2);
  // Each refusal is in a 201 answer: no request failed.
  expect(app.errors).toEqual([]);
});

test('while the agent works, a dropped folder gives one toast naming every file', async ({ page, app }) => {
  await open(page, app, 'prose');
  await page.route('**/api/files', r => (r.request().method() === 'POST' ? r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'busy: the agent is applying comments' }) }) : r.fallback()));
  await drop(page, '[data-dir="files"]', ['a.md', 'b.md'], ['huge.bin']);
  const t = page.locator('.toast').filter({ hasText: '沒有加入' });
  await expect(t).toHaveCount(1);
  await expect(t).toContainText('a.md（agent 正在處理，等它結束再加）');
  await expect(t).toContainText('b.md（agent 正在處理，等它結束再加）');
  await expect(t).toContainText('huge.bin（大於 20 MB）');
  await page.waitForTimeout(500);
  await expect(page.locator('.toast')).toHaveCount(1);
});

test('a read that failed is tried again the next time', async ({ page, app }) => {
  await open(page, app, 'prose');
  let fail = true;
  await page.route('**/api/refs/view?**', r => (fail ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"disk on fire"}' }) : r.fallback()));
  await node(page, 'Coffee class booking').click();
  await expect(page.locator('.pane.show .ro-bar')).toContainText('disk on fire');
  fail = false;
  await node(page, 'design.md').click();
  await node(page, 'Coffee class booking').click();
  await expect(page.locator('.pane.show .content h1')).toHaveText('Page 2001');
});

test('a long tree scrolls in the rail; the views, the versions and a low menu stay on screen', async ({ page, app }) => {
  const many: Record<string, string> = {};
  for (let i = 0; i < 30; i++) many[`a/f${String(i).padStart(2, '0')}.md`] = 'x';
  for (let i = 0; i < 30; i++) many[`b/g${String(i).padStart(2, '0')}.md`] = 'x';
  files(app, many);
  await page.addInitScript(() => localStorage.setItem('sf-tree-open:coffee', JSON.stringify(['refs', 'files', 'files/a', 'files/b'])));
  await open(page, app, 'prose');
  await expect(node(page, 'g29.md')).toHaveCount(1);
  await expect(page.locator('#verPill')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.vbtn[data-view="api"]')).toBeInViewport({ ratio: 1 });
  const tree = page.locator('#ftree');
  expect(await tree.evaluate(t => t.scrollHeight > t.clientHeight)).toBe(true);
  // A menu on a row at the bottom of what shows is not cut off by the scrolling tree.
  const low = await tree.evaluate(t => {
    const r = t.getBoundingClientRect();
    const rows = [...t.querySelectorAll<HTMLElement>('.fnode[data-node^="file:"]')].filter(n => {
      const b = n.getBoundingClientRect();
      return b.top >= r.top && b.bottom <= r.bottom;
    });
    return rows.at(-1)!.dataset.node!;
  });
  await page.locator(`[data-node="${low}"]`).hover();
  await page.locator(`[data-node="${low}"] .fm`).click();
  await expect(page.locator('#ftree .fmenu')).toBeInViewport({ ratio: 1 });
  const box = (await page.locator('#ftree .fmenu').boundingBox())!;
  const hit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.fmenu'), { x: box.x + 20, y: box.y + box.height - 12 });
  expect(hit).toBe(true);
  expect(app.errors).toEqual([]);
});

test('a folder renamed while open stays open, and the file shown in it stays shown', async ({ page, app }) => {
  files(app, { 'notes/brand-copy.md': '# Brand copy\n' });
  await open(page, app, 'prose');
  await page.locator('[data-dir="files/notes"]').click();
  await node(page, 'brand-copy.md').click();
  await expect(page.locator('.pane.show .content h1')).toHaveText('Brand copy');
  // The ⋯ is reached by keyboard.
  await page.locator('[data-dir="files/notes"] .fm').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#ftree .fmenu')).toBeVisible();
  await expect(page.locator('#ftree .fmenu .vitem').first()).toBeFocused();
  await page.locator('#ftree .fmenu [data-act="rename"]').press('Enter');
  await page.locator('#ftree .frename').fill('copy');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-dir="files/copy"]')).toHaveAttribute('aria-expanded', 'true');
  await expect(node(page, 'brand-copy.md')).toHaveClass(/\bon\b/);
  await expect(page.locator('.pane.show .content h1')).toHaveText('Brand copy');
  await expect(page.locator('#viewBlock')).toHaveText('files/copy/brand-copy.md');
  await page.reload();
  await expect(node(page, 'brand-copy.md')).toBeVisible();
  expect(app.errors).toEqual([]);
});

test('nothing read-only takes a comment', async ({ page, app }) => {
  await open(page, app, 'prose');
  await node(page, 'Coffee class booking').click();
  await expect(page.locator('.pane.show .content h1')).toHaveText('Page 2001');
  await page.keyboard.press('c');
  await expect(page.locator('body')).not.toHaveClass(/commenting/);
  await expect(page.locator('.toast').last()).toContainText('唯讀');
  // Comment mode on, then a reference opened: it goes off; a drag on the page places nothing.
  await node(page, 'design.md').click();
  await page.keyboard.press('c');
  await expect(page.locator('body')).toHaveClass(/commenting/);
  await node(page, 'Coffee class booking').click();
  await expect(page.locator('body')).not.toHaveClass(/commenting/);
  const h = (await page.locator('.pane.show .content h1').boundingBox())!;
  await page.mouse.move(h.x + 5, h.y + 5);
  await page.mouse.down();
  await page.mouse.move(h.x + 200, h.y + 80, { steps: 5 });
  await page.mouse.up();
  await page.mouse.click(h.x + 20, h.y + 20);
  await expect(page.locator('#popover')).toBeHidden();
  expect(app.errors).toEqual([]);
});

test('Remove moves a file to the trash', async ({ page, app }) => {
  files(app, { 'error-codes.xlsx': 'x' });
  await open(page, app, 'prose');
  await node(page, 'error-codes.xlsx').click();
  await node(page, 'error-codes.xlsx').locator('.fm').click();
  await page.locator('#ftree .fmenu [data-act="remove"]').click();
  await expect(node(page, 'error-codes.xlsx')).toHaveCount(0);
  expect(existsSync(join(app.dir, 'files/error-codes.xlsx'))).toBe(false);
  const trash = join(app.dir, '..', '.trash');
  const bins = readdirSync(trash);
  expect(bins.some(b => existsSync(join(trash, b, 'error-codes.xlsx')))).toBe(true);
  // What was shown goes back to design.md.
  await expect(page.locator('.pane.show .content .ro-bar')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('a folder is renamed on its row, a file moved, and a folder removed after asking', async ({ page, app }) => {
  files(app, { 'notes/brand-copy.md': '# Brand\n', 'legacy-specs/booking-v1.md': 'v1', 'error-codes.xlsx': 'x' });
  await open(page, app, 'prose');
  await page.locator('[data-dir="files/notes"] .fm').click();
  await page.locator('#ftree .fmenu [data-act="rename"]').click();
  await page.locator('#ftree .frename').fill('copy');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-dir="files/copy"]')).toBeVisible();
  expect(existsSync(join(app.dir, 'files/copy/brand-copy.md'))).toBe(true);
  // Move to folder…: the folders, in the menu.
  await node(page, 'error-codes.xlsx').locator('.fm').click();
  await page.locator('#ftree .fmenu [data-act="move"]').click();
  await expect(page.locator('#ftree .fmenu .vt')).toHaveText(['copy/', 'legacy-specs/']);
  await page.locator('#ftree .fmenu [data-to="legacy-specs"]').click();
  await expect.poll(() => existsSync(join(app.dir, 'files/legacy-specs/error-codes.xlsx'))).toBe(true);
  // Remove the folder: the row asks first.
  await page.locator('[data-dir="files/legacy-specs"] .fm').click();
  await page.locator('#ftree .fmenu [data-act="remove-dir"]').click();
  await expect(page.locator('[data-dir="files/legacy-specs"] .fn')).toHaveText('移除 legacy-specs/ 和裡面 2 個檔案？');
  await page.locator('[data-dir="files/legacy-specs"] [data-no]').click();
  expect(existsSync(join(app.dir, 'files/legacy-specs'))).toBe(true);
  await page.locator('[data-dir="files/legacy-specs"] .fm').click();
  await page.locator('#ftree .fmenu [data-act="remove-dir"]').click();
  await page.locator('[data-dir="files/legacy-specs"] [data-yes]').click();
  await expect(page.locator('[data-dir="files/legacy-specs"]')).toHaveCount(0);
  expect(existsSync(join(app.dir, 'files/legacy-specs'))).toBe(false);
  expect(app.errors).toEqual([]);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the tree is a card under the rail', async ({ page, app }) => {
    files(app, { 'error-codes.xlsx': 'x' });
    await open(page, app, 'prose');
    await expect(page.locator('#rail #ftree')).toHaveCount(0);
    await expect(page.locator('#rail + #ftree')).toBeVisible();
    // ⋯ always shows; rows are bigger.
    await expect(node(page, 'error-codes.xlsx').locator('.fm')).toHaveCSS('opacity', '1');
    await expect(node(page, 'error-codes.xlsx')).toHaveCSS('font-size', '14px');
    // Only while Document is the view.
    await page.locator('.vbtn[data-view="flow"]').click();
    await expect(page.locator('#ftree')).toBeHidden();
    await page.locator('.vbtn[data-view="prose"]').click();
    await expect(page.locator('#rail + #ftree')).toBeVisible();
    expect(app.errors).toEqual([]);
  });
});

test("a Design reference shows no marker comments: no ids, no comments", async ({ page, app }) => {
  await page.route('**/api/refs/view?**', r =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ version: 14, md: '# Coffee class API design\n\n<!-- @id p-goal -->\nBook a class.\n<!-- @sf-comment id=c1 target="prose:doc#p-goal" at=2026-12-16T10:00 status=open -->return 409<!-- /@sf-comment -->\n' }),
    }),
  );
  await open(page, app, 'prose');
  await node(page, 'coffee-api').click();
  const pane = page.locator('.pane.show .content');
  await expect(pane.locator('h1')).toHaveText('Coffee class API design');
  await expect(pane).toContainText('Book a class.');
  await expect(pane).not.toContainText('@id');
  await expect(pane).not.toContainText('@sf-comment');
  await expect(pane).not.toContainText('return 409');
  expect(app.errors).toEqual([]);
});

test('a dropped folder leaves its dot-files and dot-folders behind, without a word', async ({ page, app }) => {
  await open(page, app, 'prose');
  const posts: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/api/files')) posts.push(r.url());
  });
  await drop(page, '[data-dir="files"]', ['notes/a.md', 'notes/.DS_Store', '.git/HEAD', 'notes/.cache/x.md']);
  await expect(page.locator('.toast').filter({ hasText: '已加入 1 個檔案' })).toBeVisible();
  await expect(page.locator('.toast').filter({ hasText: '沒有加入' })).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(existsSync(join(app.dir, 'files/notes/.DS_Store'))).toBe(false);
  expect(app.errors).toEqual([]);
});

test("a busy answer to a move or a remove is said in the page's language", async ({ page, app }) => {
  files(app, { 'a.md': 'x' });
  await open(page, app, 'prose');
  await page.route('**/api/files', r =>
    ['PATCH', 'DELETE'].includes(r.request().method()) ? r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'busy: the agent is applying comments; change the files when it is done', code: 'busy' }) }) : r.fallback(),
  );
  await node(page, 'a.md').locator('.fm').click();
  await page.locator('#ftree .fmenu [data-act="remove"]').click();
  await expect(page.locator('.toast').last()).toHaveText('agent 正在處理，等它結束再改檔案');
  expect(app.errors.filter(e => !/status of 409/.test(e))).toEqual([]);
});

test('a reference shown in the middle is read again when its version moves', async ({ page, app }) => {
  await open(page, app, 'prose');
  await node(page, 'Booking error codes').click();
  const bar = page.locator('.pane.show .content .ro-bar');
  await expect(bar).toContainText('v3');
  await node(page, 'Booking error codes').locator('.fm').click();
  // The menu of a dimmed row is above the middle, not under it.
  await page.locator('#ftree .fmenu [data-act="follow"]').click({ timeout: 5000 });
  // Followed again: the check takes in v5, and the middle shows it without a click.
  await expect(bar).toContainText('v5');
  await expect(page.locator('.pane.show .content')).toContainText('version 5');
  expect(app.errors).toEqual([]);
});

test('an open menu closes when its row scrolls out of the tree', async ({ page, app }) => {
  const many: Record<string, string> = {};
  for (let i = 0; i < 40; i++) many[`a/f${String(i).padStart(2, '0')}.md`] = 'x';
  files(app, many);
  await page.addInitScript(() => localStorage.setItem('sf-tree-open:coffee', JSON.stringify(['refs', 'files', 'files/a'])));
  await open(page, app, 'prose');
  await node(page, 'f00.md').locator('.fm').click();
  await expect(page.locator('#ftree .fmenu')).toBeVisible();
  await page.locator('#ftree').evaluate(t => (t.scrollTop = t.scrollHeight));
  await expect(page.locator('#ftree .fmenu')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('a move the server never answers gives up after 30 seconds, says so, and the tree goes on', async ({ page, app }) => {
  files(app, { 'a.md': 'x', 'd/b.md': 'y' });
  await page.clock.install();
  await open(page, app, 'prose');
  await page.route('**/api/files', r => (r.request().method() === 'PATCH' ? new Promise(() => {}) : r.fallback()));
  await node(page, 'a.md').locator('.fm').click();
  await page.locator('#ftree .fmenu [data-act="move"]').click();
  await page.locator('#ftree .fmenu [data-act="to"][data-to="d"]').click();
  await page.clock.fastForward('00:31');
  await expect(page.locator('.toast').last()).toHaveText('Specfit 30 秒都沒有回應；重新載入頁面，看看檔案現在在哪裡');
});

test('a GitHub issue is read into a snapshot, grouped under GitHub, and every node says whether the agent reads it', async ({ page, app }) => {
  const ISSUE = 'https://github.com/acme/demo-app/issues/42';
  const JIRA = 'https://acme.atlassian.net/browse/EX-1';
  setIssues(app, { [ISSUE]: { title: 'Phone on booking', state: 'OPEN', comments: 8 } });
  files(app, { 'notes.md': '# Notes\n', 'flow.pdf': '%PDF\u0000\u0001' });
  await open(page, app, 'prose');
  await page.locator('#btnRefs').click();
  await page.locator('#rfUrl').fill(ISSUE);
  await page.locator('#rfAdd button').click();
  await expect(page.locator('.rf-ref').filter({ hasText: ISSUE })).toHaveCount(1);
  await page.locator('#rfPrd').uncheck();
  await page.locator('#rfUrl').fill(JIRA);
  await page.locator('#rfAdd button').click();
  await expect(page.locator('.rf-group b')).toHaveText(['Confluence', 'GitHub', 'Figma', '其他連結']);
  await expect(page.locator('.rf-group .rf-reads')).toHaveText(['PRD、Design 頁面在產生 design 時讀', 'agent 每一輪都讀內容', '只存連結', '只存連結']);
  const row = page.locator('.rf-ref').filter({ hasText: ISSUE });
  await expect(row.locator('.rf-tag').first()).toHaveText('Issue');
  await expect(row.locator('.rf-meta')).toHaveText('Open · 8 則留言');
  await expect(page.locator('.rf-ref').filter({ hasText: JIRA }).locator('.rf-tag')).toHaveText('連結');
  await page.locator('#rfDone').click();
  // The tree: the issue under GitHub, read every round; the PRD only when the design is written; links and a PDF not read.
  await expect(page.locator('[data-dir="refs/issue"] .fn')).toHaveText('GitHubgithub.com');
  const issue = node(page, '#42 Phone on booking');
  await expect(issue.locator('.fv')).toHaveText('open');
  await expect(issue.locator('.fdot')).toHaveClass(/\bread\b/);
  await expect(node(page, 'Coffee class booking').locator('.fdot')).toHaveClass(/\bwrite\b/);
  await expect(node(page, 'Booking error codes').locator('.fdot')).toHaveClass(/\bno\b/);
  await expect(node(page, 'EX-1').locator('.fdot')).toHaveClass(/\bno\b/);
  await expect(node(page, 'notes.md').locator('.fdot')).toHaveClass(/\bread\b/);
  await expect(node(page, 'flow.pdf').locator('.fdot')).toHaveClass(/\bno\b/);
  await expect(page.locator('#ftree > .fctx')).toContainText('agent 會讀 2 項');
  // The snapshot, read-only; read again after it changed, and it says so.
  await issue.click();
  await expect(page.locator('.ro-bar')).toContainText('唯讀 · 用 gh 讀進來的快照');
  await expect(page.locator('.pane.show .doc h1')).toHaveText('Phone on booking');
  setIssues(app, { [ISSUE]: { title: 'Phone on booking', state: 'CLOSED', comments: 9 } });
  await page.locator('[data-ro-reread]').click();
  await expect(issue.locator('.fv.upd')).toHaveText('新');
  await expect(page.locator('.pane.show .doc')).toContainText('Comment 9');
  // gh failing keeps the snapshot and says why.
  setIssues(app, { [ISSUE]: 'gh is not logged in: run gh auth login in a terminal' });
  await page.locator('#btnRefs').click();
  await row.locator('[data-more]').click();
  await row.locator('[data-reread]').click();
  await expect(row.locator('.rf-err')).toContainText('讀不到：gh is not logged in');
  await expect(row.locator('.rf-err')).toContainText('先用');
  expect(app.errors).toEqual([]);
});
