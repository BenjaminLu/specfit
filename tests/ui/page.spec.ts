// The Specfit page against a real server on a temp copy of the fixture.
// Run: bunx playwright test tests/ui/page.spec.ts
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { doc, el, expect, open, test, useFake } from './app.ts';

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('renders five views from the fixture; sequence shows the red ! issue on GET /classes/{id}/seats', async ({ page, app }) => {
  await open(page, app, 'sequence');
  const m2 = el(page, 'sequence:booking#m2');
  await expect(m2).toHaveClass(/st-bad/);
  await expect(m2.locator('.bad-dot')).toHaveCount(1);
  await expect(m2.locator('.bad-txt')).toContainText('GET /classes/{id}/seats');
  for (const [key, hash, sel] of [
    ['1', 'prose', '.doc h1'],
    ['2', 'flow', '[data-eid="flow:user-booking#submit"]'],
    ['3', 'sequence', '[data-eid="sequence:booking#m4"]'],
    ['4', 'er', '[data-eid="erd:core#bookings"]'],
    ['5', 'api', '[data-eid="openapi:api#postBookings"]'],
  ] as const) {
    await page.keyboard.press(key);
    await expect(page).toHaveURL(new RegExp(`#${hash}$`));
    await expect(page.locator(`.pane.show ${sel}`).first()).toBeVisible();
  }
  await expect(el(page, 'openapi:api#missing:GET:/classes/{id}/seats')).toBeVisible();
  expect(app.errors).toEqual([]);
});

test('no request leaves 127.0.0.1 in any of the five views, and the bundled fonts load', async ({ page, app }) => {
  await open(page, app, 'prose');
  for (const key of ['1', '2', '3', '4', '5']) {
    await page.keyboard.press(key);
    await expect(page.locator('.pane.show .content')).not.toBeEmpty();
  }
  await page.evaluate(() => document.fonts.ready);
  // The family compared whole: "Geist Mono" is not "Geist".
  for (const [font, family] of [['500 14px Geist', 'Geist'], ['500 12px "Geist Mono"', 'Geist Mono'], ['500 20px Newsreader', 'Newsreader']] as const) {
    expect(await page.evaluate(([f, fam]) => document.fonts.check(f) && [...document.fonts].some(x => x.status === 'loaded' && x.family.replace(/"/g, '') === fam), [font, family] as const), family).toBe(true);
  }
  expect(app.external).toEqual([]);
});

test('a comment on the missing-operation placeholder is one plain token in design.md and comes back on the same element', async ({ page, app }) => {
  await open(page, app, 'api');
  await page.keyboard.press('c');
  const ph = el(page, 'openapi:api#missing:GET:/classes/{id}/seats');
  await ph.locator('.opath').click();
  await page.locator('#popText').fill('補上這支 API');
  await page.locator('#popText').press('Enter');
  await expect.poll(() => app.md()).toContain('補上這支 API');
  const marker = app.md().match(/<!-- @sf-comment .*? -->/)![0];
  const target = /target="([^"]*)"/.exec(marker)![1]!;
  expect(target).toBe('openapi:api#missing:GET:/classes/{id}/seats');
  expect(target).not.toMatch(/[%\s]/);
  await page.reload();
  await expect(page.locator('.pane.show .cdot')).toHaveCount(1);
  // The dot is placed after layout settles (fonts, the overlay's frame): read both boxes until it sits on the element.
  await expect
    .poll(async () => {
      const dot = await page.locator('.pane.show .cdot').boundingBox();
      const box = await el(page, 'openapi:api#missing:GET:/classes/{id}/seats').boundingBox();
      if (!dot || !box) return false;
      const y = dot.y + dot.height / 2;
      return y >= box.y - 12 && y <= box.y + box.height;
    })
    .toBe(true);
});

test('the request body says the signature covers the compact JSON in the curl', async ({ page, app }) => {
  await open(page, app, 'api', '?lang=zh-TW');
  await expect(el(page, 'openapi:api#postBookings').locator('.sig-body-note')).toContainText('簽章用的是壓縮後的 JSON（curl 裡那份）');
  await expect(el(page, 'openapi:api#getClasses').locator('.sig-body-note')).toHaveCount(0);
});

test.describe('English copy', () => {
  test('API view: GET /classes shows the example URL and a Query group with from, level, limit', async ({ page, app }) => {
    await open(page, app, 'api', '?lang=en');
    const op = el(page, 'openapi:api#getClasses');
    await expect(op.locator('.req-line')).toContainText('GET');
    await expect(op.locator('.req-line code')).toHaveText('/classes?from=2026-12-20&level=beginner&limit=20');
    const query = op.locator('.ptab', { has: page.locator('.ptab-h', { hasText: 'Query' }) });
    await expect(query.locator('.pr')).toHaveCount(3);
    await expect(query.locator('.pr', { hasText: 'from' })).toContainText('string(date)');
    await expect(query.locator('.pr', { hasText: 'level' })).toContainText('beginner | advanced');
    await expect(query.locator('.pr', { hasText: 'limit' })).toContainText('default 20 · maximum 100');
  });
});

test("the auth card's X-Signature for the POST /bookings example equals node:crypto's HMAC of the string to sign", async ({ page, app }) => {
  await open(page, app, 'api');
  const body = JSON.stringify({ class_id: 12, name: '王小明', email: 'ming@example.com' });
  const toSign = ['POST', '/bookings', '', '1797408000', '7f3c9a1e5b2d', createHash('sha256').update(body).digest('hex')].join('\n');
  const sig = createHmac('sha256', 'demo-secret').update(toSign).digest('hex');
  await expect(page.locator('#sigOut')).toContainText(`X-Signature: ${sig}`);
  await expect(page.locator('#sigTitle')).toHaveText('POST /bookings');
});

test('Copy curl on GET /classes copies a command with the four signature headers and the sorted query', async ({ page, app }) => {
  await open(page, app, 'api');
  await el(page, 'openapi:api#getClasses').locator('[data-copy-curl]').click();
  await expect.poll(() => clipboard(page)).toContain('curl -X GET');
  const curl = await clipboard(page);
  expect(curl).toContain("'https://api.example.com/classes?from=2026-12-20&level=beginner&limit=20'");
  const toSign = ['GET', '/classes', 'from=2026-12-20&level=beginner&limit=20', '1797408000', '7f3c9a1e5b2d', createHash('sha256').update('').digest('hex')].join('\n');
  for (const h of ['X-Client-Id: web-app', 'X-Timestamp: 1797408000', 'X-Nonce: 7f3c9a1e5b2d', `X-Signature: ${createHmac('sha256', 'demo-secret').update(toSign).digest('hex')}`]) {
    expect(curl).toContain(`-H '${h}'`);
  }
});

test('API view: POST /bookings 201 shows a JSON block that copies as real JSON, with the foreign key beside class_id', async ({ page, app }) => {
  await open(page, app, 'api');
  const r201 = el(page, 'openapi:api#postBookings@201');
  const json = r201.locator('.json');
  await expect(json.locator('code', { hasText: '"class_id"' }).locator('xpath=following-sibling::span[1]')).toHaveText('integer · → classes.id');
  await json.locator('[data-copy-json]').click();
  await expect.poll(() => clipboard(page)).toContain('"created_at"');
  const v = JSON.parse(await clipboard(page));
  expect(Object.keys(v)).toEqual(['id', 'class_id', 'name', 'email', 'created_at']);
  await expect(r201.locator('.rh')).toContainText('Location: /bookings/101');
});

test('C → click POST /bookings → type → Enter saves a comment marker to design.md and the mode stays on', async ({ page, app }) => {
  await open(page, app, 'sequence');
  await page.keyboard.press('c');
  await expect(page.locator('body')).toHaveClass(/commenting/);
  await el(page, 'sequence:booking#m4').locator('text.lbl').click();
  await page.locator('#popText').fill('送出前要先確認還有名額');
  await page.locator('#popText').press('Enter');
  await expect.poll(() => app.md()).toContain('target="sequence:booking#m4"');
  expect(app.md()).toMatch(/<!-- @sf-comment id=c1 target="sequence:booking#m4" at=\S+ status=open -->送出前要先確認還有名額<!-- \/@sf-comment -->/);
  await expect(page.locator('#popover')).toBeHidden();
  await expect(page.locator('body')).toHaveClass(/commenting/);
  await expect(page.locator('.pane.show .cdot')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(/commenting/);
});

test('drag over two ER tables makes one comment with two targets', async ({ page, app }) => {
  await open(page, app, 'er');
  await page.keyboard.press('c');
  await expect(page.locator('#modeBar')).toBeVisible();
  await page.locator('#stage').evaluate(e => Promise.all(e.getAnimations({ subtree: true }).map(a => a.finished)));
  const box = async (t: string) => (await el(page, t).boundingBox())!;
  const [a, b, rel] = await Promise.all([box('erd:core#classes'), box('erd:core#bookings'), box('erd:core#rel:bookings.class_id>classes.id')]);
  const cy = (r: typeof a) => r.y + r.height / 2;
  // Both table centres inside the box, the relation's centre outside it.
  const top = Math.min(cy(a), cy(b)) - 2;
  expect(cy(rel)).toBeLessThan(top);
  await page.mouse.move(Math.min(a.x, b.x) - 4, top);
  await page.mouse.down();
  await page.mouse.move(Math.max(a.x + a.width, b.x + b.width) + 4, Math.max(a.y + a.height, b.y + b.height) + 4, { steps: 8 });
  await page.mouse.up();
  await page.locator('#popText').fill('兩張表都要加 updated_at');
  await page.locator('#popText').press('Enter');
  await expect.poll(() => app.md()).toContain('兩張表都要加 updated_at');
  const markers = app.md().match(/<!-- @sf-comment .*? -->/g) ?? [];
  expect(markers).toHaveLength(1);
  expect(markers[0]).toContain('target="erd:core#classes erd:core#bookings"');
});

test('dragging an ER table writes .layout.json, not design.md, and the table stays there after a reload', async ({ page, app }) => {
  await open(page, app, 'er');
  await page.locator('#stage').evaluate(e => Promise.all(e.getAnimations({ subtree: true }).map(a => a.finished)));
  const before = app.md();
  const t = el(page, 'erd:core#bookings');
  const b0 = (await t.boundingBox())!;
  await page.mouse.move(b0.x + 40, b0.y + 15);
  await page.mouse.down();
  await page.mouse.move(b0.x + 40, b0.y + 135, { steps: 6 });
  await page.mouse.up();
  const layoutPath = join(app.dir, '.layout.json');
  await expect.poll(() => (existsSync(layoutPath) ? JSON.parse(readFileSync(layoutPath, 'utf8')).core?.bookings?.y : undefined)).toBeGreaterThan(100);
  expect(app.md()).toBe(before);
  await page.reload();
  await expect(el(page, 'erd:core#bookings')).toBeVisible();
  await expect.poll(async () => (await el(page, 'erd:core#bookings').boundingBox())?.y ?? 0).toBeGreaterThan(b0.y + 60);
});

test('a broken DBML block shows the error line on ER and the other four views still render', async ({ page, app }) => {
  await open(page, app, 'er');
  await expect(el(page, 'erd:core#bookings')).toBeVisible();
  app.write(app.md().replace('  class_id int\n', 'Table {\n'));
  await expect(page.locator('.pane.show .block-error')).toContainText(/line \d+: /);
  await expect(el(page, 'erd:core#bookings')).toBeVisible();
  for (const [key, sel] of [
    ['1', '.doc h1'],
    ['2', '[data-eid="flow:user-booking#submit"]'],
    ['3', '[data-eid="sequence:booking#m4"]'],
    ['5', '[data-eid="openapi:api#postBookings"]'],
  ] as const) {
    await page.keyboard.press(key);
    await expect(page.locator(`.pane.show ${sel}`).first()).toBeVisible();
    await expect(page.locator('.pane.show .block-error')).toHaveCount(0);
  }
});

test('editing the file re-renders within 1 s and keeps the current view and scroll', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await open(page, app, 'api');
  const panes = page.locator('#panes');
  await panes.evaluate(p => (p.scrollTop = 400));
  const before = await panes.evaluate(p => p.scrollTop);
  expect(before).toBeGreaterThan(100);
  const t0 = Date.now();
  app.write(app.md().replace('summary: 建立預約', 'summary: 建立一筆預約'));
  await expect(el(page, 'openapi:api#postBookings').locator('.osum')).toHaveText('建立一筆預約', { timeout: 1000 });
  expect(Date.now() - t0).toBeLessThan(1000);
  await expect(page).toHaveURL(/#api$/);
  expect(Math.abs((await panes.evaluate(p => p.scrollTop)) - before)).toBeLessThanOrEqual(2);
});

test('prose paragraph inline edit creates a new version', async ({ page, app }) => {
  await open(page, app, 'prose');
  const v0 = (await doc(app)).version;
  const p = el(page, 'prose:doc#p-out');
  await p.dblclick();
  await expect(p).toHaveAttribute('contenteditable', 'true');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('付款與候補名單不在這一版。');
  await page.keyboard.press('Enter');
  await expect.poll(() => app.md()).toContain('付款與候補名單不在這一版。');
  const d = await doc(app);
  expect(d.version).toBeGreaterThan(v0);
  expect(d.history.at(-1)!.note).toBe('edit p-out');
  await expect(page.locator('#verPill b')).toHaveText(`v${d.version}`);
});

test('prose reads as a document; editing it shows its Markdown, and its lines are kept', async ({ page, app }) => {
  const list = '- **名額** 見 [規則](https://x.test/r)\n- 第二點';
  const line = app.md().split('\n').findIndex(l => l.includes('@id p-out')) + 1;
  app.write(app.md().split('\n').map((l, i) => (i === line ? list : l)).join('\n') + '\n```json\n{"a": 1}\n```\n');
  await open(page, app, 'prose');
  const p = el(page, 'prose:doc#p-out');
  await expect(p.locator('li')).toHaveCount(2);
  await expect(p.locator('b')).toHaveText('名額');
  await expect(p.locator('a')).toHaveAttribute('href', 'https://x.test/r');
  await expect(page.locator('.pane.show .code pre')).toHaveText('{"a": 1}');
  await p.locator('li').nth(1).dblclick();
  await expect(p).toHaveText(list);
  await page.keyboard.press('Escape');
  await expect(p.locator('li')).toHaveCount(2);
  await p.locator('li').nth(1).dblclick();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('，補一句');
  await page.keyboard.press('Enter');
  await expect.poll(() => app.md()).toContain(`${list}，補一句\n`);
  await expect(p.locator('li')).toHaveCount(2);
  expect(app.errors).toEqual([]);
});

test('the Enter that ends a composed word (keyCode 229) saves nothing: prose, a new comment, an edited one', async ({ page, app }) => {
  const composed = (sel: string) => page.locator(sel).evaluate(i => i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })));
  await open(page, app, 'prose');
  const p = el(page, 'prose:doc#p-out');
  await p.dblclick();
  await composed('[contenteditable="true"]');
  await expect(p).toHaveAttribute('contenteditable', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('3');
  await page.keyboard.press('c');
  await el(page, 'sequence:booking#m4').locator('text.lbl').click();
  await page.locator('#popText').fill('先確認名額');
  await composed('#popText');
  await expect(page.locator('#popover')).toBeVisible();
  await page.locator('#popText').press('Enter');
  await expect(page.locator('#popover')).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('.tab[data-tab="comments"]').click();
  await page.locator('#sideBody .card [data-edit]').click();
  await composed('#sideBody .card input');
  await expect(page.locator('#sideBody .card input')).toBeVisible();
  expect(app.errors).toEqual([]);
});

/** Hides or shows the page, as another tab in front of it would. */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate(h => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

test('a hidden page gives its event stream back, and catches up when it is shown again', async ({ page, app }) => {
  let reads = 0;
  page.on('request', r => void (r.url().endsWith('/api/doc') && reads++));
  const stream = page.waitForRequest(r => r.url().endsWith('/api/events'));
  await open(page, app, 'prose');
  const gone = page.waitForEvent('requestfailed', r => r.url().endsWith('/api/events'));
  await stream;
  await setHidden(page, true);
  await gone;
  const before = reads;
  app.write(app.md().replace('付款、候補名單與取消預約不在這一版。', '付款不在這一版。'));
  await expect.poll(async () => (await doc(app)).version).toBeGreaterThan(1);
  await page.waitForTimeout(400);
  expect(reads).toBe(before);
  await setHidden(page, false);
  await expect(el(page, 'prose:doc#p-out')).toContainText('付款不在這一版。');
  // and it is listening again
  app.write(app.md().replace('付款不在這一版。', '退款不在這一版。'));
  await expect(el(page, 'prose:doc#p-out')).toContainText('退款不在這一版。');
  expect(app.errors).toEqual([]);
});

test('a round that ends while the page is hidden is shown on return, and only then was the stream given back', async ({ page, app }) => {
  useFake(app, 'happy', { FAKE_WAIT: '600' });
  await open(page, app, 'sequence');
  await page.evaluate(() => fetch('api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'sequence:booking#m4', text: '先確認名額' }) }));
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  await expect(page.locator('#status .agent')).toHaveCount(1);
  const gone = page.waitForEvent('requestfailed', r => r.url().endsWith('/api/events'));
  await setHidden(page, true);
  await gone;
  await setHidden(page, false);
  await expect(page.locator('#status .agent')).toHaveCount(0);
  await expect(page.locator('#sideBody')).toContainText('套用了 1 則評論');
  await expect(page.locator('#verPill b')).toHaveText(`v${(await doc(app)).version}`);
  expect(app.errors).toEqual([]);
});

test.describe('a long path', () => {
  test.use({ lang: 'en', locale: 'en-US' });
  test('is cut short, with the whole of it in its title; the status stays whole', async ({ page, app }) => {
    const long = `/Users/someone/${'a-long-folder/'.repeat(8)}coffee/design.md`;
    await page.route('**/api/doc', async route => {
      const r = await route.fetch();
      await route.fulfill({ response: r, json: { ...(await r.json()), path: long } });
    });
    for (const width of [1440, 1280, 1100, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await open(page, app);
      await expect(page.locator('#statBtn')).toContainText('1 inconsistent');
      expect(await page.locator('#statBtn').evaluate(b => b.scrollWidth - b.clientWidth), `${width}`).toBeLessThanOrEqual(0);
      await expect(page.locator('.doc-id .path').first()).toHaveAttribute('title', long);
      expect((await page.locator('.doc-id').boundingBox())!.width, `${width}`).toBeGreaterThan(60);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await page.locator('.actions').evaluate(a => a.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
    }
  });
});

test('version menu previews v1 read-only and comment mode is disabled there', async ({ page, app }) => {
  await open(page, app, 'sequence');
  app.write(app.md().replace('  submit --> done\n', '  submit --> done\n  done --> browse\n'));
  await expect(page.locator('#verPill b')).toHaveText('v2');
  await page.locator('#verPill').click();
  await page.locator('.vitem[data-ver="1"]').click();
  await expect(page.locator('#previewBanner')).toBeVisible();
  await expect(page.locator('#previewBanner')).toContainText('v1');
  await page.keyboard.press('2');
  await expect(el(page, 'flow:user-booking#e:done-browse')).toHaveCount(0);
  await page.keyboard.press('c');
  await expect(page.locator('body')).not.toHaveClass(/commenting/);
  await expect(page.locator('#btnComment')).toBeDisabled();
  await page.locator('#exitPreview').click();
  await expect(page.locator('#previewBanner')).toBeHidden();
  await expect(el(page, 'flow:user-booking#e:done-browse')).toHaveCount(1);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`390 px, ${scheme}: no horizontal scroll and no console errors`, async ({ page, app }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, app, 'prose');
    for (const key of ['1', '2', '3', '4', '5']) {
      await page.keyboard.press(key);
      await expect(page.locator('.pane.show .content')).not.toBeEmpty();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
    await page.locator('#btnTheme').click();
    await page.keyboard.press('?');
    await page.keyboard.press('Escape');
    expect(app.errors).toEqual([]);
  });
}

test.describe('zh-CN', () => {
  test.use({ lang: 'zh-CN' });
  test('zh-CN locale converts UI copy and leaves design text untouched', async ({ page, app }) => {
    await open(page, app, 'prose');
    await expect(page.locator('#btnComment')).toContainText('评论');
    await expect(page.locator('#btnComment')).not.toContainText('評論');
    await expect(page.locator('.vbtn[data-view="prose"]')).toContainText('原文');
    await expect(page.locator('.doc h1')).toHaveText('咖啡手沖課程預約');
    await expect(el(page, 'prose:doc#p-goal')).toContainText('讓想學手沖咖啡的人');
    await page.keyboard.press('3');
    await expect(el(page, 'sequence:booking#m2').locator('.bad-txt')).toContainText('检视');
  });

  test('zh-CN converts the words around design names, never the names', async ({ page, app }) => {
    await fetch(`${app.url}api/comments`, {
      method: 'POST',
      headers: { origin: new URL(app.url).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ target: ['sequence:booking#m1', 'flow:user-booking#submit'], text: '兩處一起改' }),
    });
    await open(page, app, 'sequence');
    await page.locator('.tab[data-tab="comments"]').click();
    const tgt = page.locator('.card .tgt').first();
    await expect(tgt).toContainText('選好時段，送出表單');
    await expect(tgt).toContainText('送出預約');
    await expect(tgt).toContainText('2 个元素');
    await page.keyboard.press('c');
    await page.locator('.pane.show .cdot').click();
    await expect(page.locator('#popTarget')).toContainText('送出表單');
    await expect(page.locator('#popTarget')).toContainText('送出預約');
  });
});

test('a Mermaid diagram too long to draw says so, above its source', async ({ page, app }) => {
  app.write(`${app.md()}\n\`\`\`mermaid\nflowchart LR\n  a --> b\n%% ${'x'.repeat(50_000)}\n\`\`\`\n`);
  await open(page, app, 'prose');
  const fig = page.locator('.pane.show figure.mmd');
  await expect(fig.locator('.mmd-no')).toBeVisible();
  await expect(fig.locator('.mmd-no')).toContainText('50000');
  await expect(fig.locator('pre')).toBeVisible();
  await expect(fig.locator('svg')).toHaveCount(0);
});

test("the document's own Mermaid diagrams are drawn in place; one that does not parse stays as its source", async ({ page, app }) => {
  app.write(`${app.md()}\n\`\`\`mermaid\nflowchart LR\n  a["One<br/>two"] --> b{"Three?"}\n\`\`\`\n\n\`\`\`mermaid\nnot a diagram\n\`\`\`\n`);
  await open(page, app, 'prose');
  const figs = page.locator('.pane.show figure.mmd');
  await expect(figs).toHaveCount(2);
  await expect(figs.nth(0).locator('.mmd-svg svg')).toBeVisible();
  await expect(figs.nth(0).locator('.mmd-svg')).toContainText('Three?');
  await expect(figs.nth(0).locator('pre')).toBeHidden();
  await expect(figs.nth(1).locator('pre')).toHaveText('not a diagram');
  await expect(figs.nth(1).locator('svg')).toHaveCount(0);
  // Drawn again for the other theme.
  const id = () => figs.nth(0).locator('.mmd-svg svg').getAttribute('id');
  const light = await id();
  await page.locator('#btnTheme').click();
  await expect.poll(id).not.toBe(light);
  expect(app.external).toEqual([]);
  expect(app.errors).toEqual([]);
});

test('a flow with many loops is drawn as a path with references, and a reference goes to its step', async ({ page, app }) => {
  const flow = 'flowchart LR\n  open([Open]) --> state{{State?}}\n  state -->|new| pick[Pick]\n  state -->|busy| wait[Wait]\n  state -->|done| over([Over])\n  pick --> send[Send]\n  send --> got{{Answer?}}\n  got -->|busy| wait\n  got -->|no| pick\n  got -->|yes| over\n  wait -->|again| state\n  wait -->|late| pick';
  app.write(app.md().replace(/(```flow id=user-booking\n)[^]*?(\n```)/, `$1${flow}$2`));
  await open(page, app, 'flow');
  await expect(el(page, 'flow:user-booking#got')).toBeVisible();
  const ref = el(page, 'flow:user-booking#e:got-pick').locator('[data-jump]');
  await expect(ref).toContainText('↑ Pick');
  await ref.click();
  await expect(page.locator('.fx-pulse')).toHaveCount(1);
  expect(app.errors).toEqual([]);
});

test('N1 a design whose block and paragraph ids are Chinese draws in every view, and takes a comment', async ({ page, app }) => {
  // Element ids inside a block follow Mermaid's and DBML's own rules (the parsers take ASCII names); the block's id and a paragraph's may be any letters.
  app.write(`# 統一碼\n\n<!-- @id 登入 -->\n先登入。\n\n\`\`\`flow id=結帳\nflowchart LR\n  pick[選課] --> pay[付款]\n\`\`\`\n\n\`\`\`sequence id=流程\nsequenceDiagram\n  %% @id user\n  participant user as 使用者\n  %% @id api\n  participant api as API\n  %% @id m1\n  user->>api: 送出\n\`\`\`\n\n\`\`\`erd id=資料\nTable classes {\n  id int [pk]\n}\n\`\`\`\n`);
  await open(page, app, 'flow');
  await expect(el(page, 'flow:結帳#pay')).toBeVisible();
  await page.keyboard.press('3');
  await expect(el(page, 'sequence:流程#m1')).toBeVisible();
  await page.keyboard.press('4');
  await expect(el(page, 'erd:資料#classes')).toBeVisible();
  await page.keyboard.press('1');
  await expect(el(page, 'prose:doc#登入')).toBeVisible();
  await expect(page.locator('.block-error')).toHaveCount(0);
  await page.evaluate(() => fetch('api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'flow:結帳#pay', text: '付款要先確認' }) }));
  await expect.poll(() => app.md()).toContain('target="flow:結帳#pay"');
  await page.keyboard.press('2');
  await page.locator('.side .tab[data-tab="comments"]').click();
  await expect(page.locator('#sideBody')).toContainText('付款要先確認');
  expect(app.md()).toContain('<!-- @id 登入 -->\n先登入。');
  expect(app.errors).toEqual([]);
});
