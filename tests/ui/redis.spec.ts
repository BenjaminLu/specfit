// The Redis view: writers → keys → readers laid out by ELK, command labels on the lines,
// hover focus, zoom inside the diagram's own box, a mismatch in red, the phone stacked,
// and comments on a key or a field.
// Run: bunx playwright test tests/ui/redis.spec.ts
import { el, expect, open, test } from './app.ts';

const SEATS = 'redis:cache#class:{class_id}:seats';
const LOCK = 'redis:cache#booking:lock:{class_id}:{email}';

test.describe('with a Redis block', () => {
  test.use({ fixture: 'redis' });

  test('draws the keys with their fields, the edges with their commands, and loads elkjs from Specfit', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.vbtn[data-view="redis"]')).toBeVisible();
    await expect(page.locator('.rv.laid')).toBeVisible();
    await expect(page.locator('.pane.show .k2')).toHaveCount(4);
    await expect(el(page, `${SEATS}.left`)).toBeVisible();
    const labels = await page.locator('.rv .lb').allTextContents();
    for (const cmd of ['HINCRBY -1', 'SET NX EX 10', 'XADD', 'ZADD / ZREM', 'HGET left', 'ZRANGEBYSCORE', 'GET', 'XREADGROUP']) expect(labels).toContain(cmd);
    // writes solid, reads dashed
    expect(await page.locator('.rv svg path.w').count()).toBeGreaterThan(0);
    expect(await page.locator('.rv svg path.r').count()).toBeGreaterThan(0);
    // writers left of the keys, readers right of them
    const writer = (await page.locator('.rv .op2[data-id="w:postBookings"]').boundingBox())!;
    const key = (await el(page, SEATS).boundingBox())!;
    const reader = (await page.locator('.rv .op2[data-id="r:getClasses"]').boundingBox())!;
    expect(writer.x + writer.width).toBeLessThan(key.x);
    expect(key.x + key.width).toBeLessThan(reader.x);
    expect(app.errors).toEqual([]);
    expect(app.external).toEqual([]);
  });

  test('a reader that is not an operation or an actor is red, with its edge and the key it reads', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.rv.laid')).toBeVisible();
    await expect(page.locator('.rv .op2.bad')).toHaveText(/retryBooking/);
    await expect(el(page, LOCK)).toHaveClass(/st-bad/);
    await expect(el(page, SEATS)).not.toHaveClass(/st-bad/);
    const color = await page.locator('.rv svg path.bad').first().getAttribute('stroke');
    expect(color).toBe('#d92d20');
    await expect(page.locator('.vbtn[data-view="redis"] .ib')).toHaveCount(1);
  });

  test('hovering a writer dims everything it does not touch', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.rv.laid')).toBeVisible();
    await page.locator('.rv .op2[data-id="w:syncUpcoming"]').hover();
    await expect(page.locator('.rv')).toHaveClass(/focus/);
    await expect(page.locator('.rv .op2[data-id="w:postBookings"]')).toHaveClass(/dim/);
    await expect(page.locator('.rv .op2[data-id="w:syncUpcoming"]')).not.toHaveClass(/dim/);
    await expect(el(page, LOCK)).toHaveClass(/dim/);
    await expect(el(page, SEATS)).not.toHaveClass(/dim/);
    await expect(page.locator('.rv .lb', { hasText: 'HSET' })).not.toHaveClass(/dim/);
    await expect(page.locator('.rv .lb', { hasText: 'XADD' })).toHaveClass(/dim/);
    await page.mouse.move(5, 5);
    await expect(page.locator('.rv')).not.toHaveClass(/focus/);
  });

  test('zoom scales the diagram; zoomed in, only its own box scrolls sideways', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.rv.laid')).toBeVisible();
    await expect(page.locator('#zoom')).toBeVisible();
    const scale = () => page.locator('.rv').evaluate(e => new DOMMatrix(getComputedStyle(e).transform).a);
    await expect.poll(scale).toBeGreaterThan(0);
    const fit = await scale();
    await page.locator('[data-zoom="in"]').click();
    await expect.poll(scale).toBeCloseTo(fit * 1.25, 2);
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await expect.poll(scale).toBeGreaterThan(fit * 1.9);
    expect(await page.locator('.rvscroll').evaluate(e => e.scrollWidth > e.clientWidth)).toBe(true);
    expect(await page.locator('#panes').evaluate(p => p.scrollWidth - p.clientWidth)).toBeLessThanOrEqual(0);
    await page.keyboard.press('-');
    await expect.poll(scale).toBeLessThan(fit * 1.9);
    await page.keyboard.press('0');
    await expect.poll(scale).toBeCloseTo(fit, 2);
    await page.locator('.rv').hover();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await expect.poll(scale).toBeGreaterThan(fit * 1.1);
  });

  test('a comment on a field is one token in design.md and comes back on that row', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.rv.laid')).toBeVisible();
    await page.keyboard.press('c');
    await el(page, `${SEATS}.left`).click();
    await page.locator('#popText').fill('can left go below zero?');
    await page.locator('#popText').press('Enter');
    await expect.poll(() => app.md()).toContain('can left go below zero?');
    const marker = app.md().match(/<!-- @sf-comment .*? -->/)![0];
    expect(/target="([^"]*)"/.exec(marker)![1]).toBe(`${SEATS}.left`);
    await page.reload();
    await expect(page.locator('.rv.laid')).toBeVisible();
    await expect(page.locator('.pane.show .cdot')).toHaveCount(1);
  });

  test('opened on another view, the Redis view is laid out when it is shown: the boxes have their real size', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'api');
    await expect(page.locator('.rv.laid')).toHaveCount(0);
    await page.locator('.vbtn[data-view="redis"]').click();
    await expect(page.locator('.pane.show .rv.laid')).toBeVisible();
    const boxes = await page.locator('.pane.show .k2').evaluateAll(es => es.map(e => (e as HTMLElement).offsetWidth));
    expect(boxes).toHaveLength(4);
    for (const w of boxes) expect(w).toBeGreaterThan(100);
    const writer = (await page.locator('.rv .op2[data-id="w:postBookings"]').boundingBox())!;
    const key = (await el(page, SEATS).boundingBox())!;
    expect(writer.x + writer.width).toBeLessThan(key.x);
    expect(app.errors).toEqual([]);
  });

  test("a comment's dot follows its row when the diagram's own box scrolls sideways", async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.rv.laid')).toBeVisible();
    await page.keyboard.press('c');
    await el(page, `${SEATS}.left`).click();
    await page.locator('#popText').fill('x');
    await page.locator('#popText').press('Enter');
    await expect(page.locator('.pane.show .cdot')).toHaveCount(1);
    await page.keyboard.press('Escape');
    for (let i = 0; i < 4; i++) await page.keyboard.press('+');
    const gap = () =>
      page.evaluate(sel => document.querySelector('.pane.show .cdot')!.getBoundingClientRect().x - document.querySelector(`[data-eid="${sel}"]`)!.getBoundingClientRect().x, `${SEATS}.left`);
    await expect.poll(() => page.locator('.rvscroll').evaluate(e => e.scrollWidth > e.clientWidth + 300)).toBe(true);
    // Scrolled to the far end the row is in view, its dot not held at the pane's edge; then back a little.
    await page.locator('.rvscroll').evaluate(e => (e.scrollLeft = e.scrollWidth));
    const x = () => page.evaluate(sel => document.querySelector(`[data-eid="${sel}"]`)!.getBoundingClientRect().x, `${SEATS}.left`);
    const end = await x();
    const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await frames();
    const before = await gap();
    // On the row's right end, as a dot sits.
    expect(before).toBeGreaterThan(0);
    await page.locator('.rvscroll').evaluate(e => (e.scrollLeft -= 150));
    await expect.poll(x).toBeGreaterThan(end + 100);
    await expect.poll(gap).toBeCloseTo(before, 0);
  });

  test('without elkjs the keys are stacked, with a note why', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/vendor/elk.js', r => r.abort());
    await open(page, app, 'redis');
    await expect(page.locator('.pane.show .rnote')).toContainText('elkjs');
    await expect(page.locator('.pane.show .rs-key')).toHaveCount(4);
    await expect(el(page, `${SEATS}.left`)).toBeVisible();
    await expect(page.locator('.pane.show .rv')).toHaveCount(0);
  });

  test("a long key keeps its type and TTL in view: the name is cut", async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, app, 'redis');
    await expect(page.locator('.rv.laid')).toBeVisible();
    const head = page.locator('.pane.show .k2h').first();
    await head.locator('code').evaluate(c => (c.textContent = 'a-very-long-key-name:'.repeat(12)));
    const box = (await head.boundingBox())!;
    for (const part of ['.ty', '.ttl']) {
      const b = (await head.locator(part).boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
  });

  test('on a phone each key stands with its writers above and its readers below', async ({ page, app }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, app, 'redis');
    const card = page.locator('.pane.show .rs-key').filter({ has: page.locator(`[data-eid="${SEATS}"]`) });
    await expect(card).toBeVisible();
    const sides = card.locator('.rs-side');
    await expect(sides).toHaveCount(2);
    // Measured in one go: the page may draw again as it settles.
    const placed = () =>
      card.evaluate(c => {
        const key = c.querySelector('.k2')!.getBoundingClientRect();
        const [above, below] = [...c.querySelectorAll('.rs-side')].map(x => x.getBoundingClientRect());
        return above!.bottom <= key.top + 1 && below!.top >= key.bottom - 1;
      });
    await expect.poll(placed).toBe(true);
    await expect(sides.nth(0)).toContainText('postBookings');
    await expect(sides.nth(1)).toContainText('getClasses');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test('a design with no Redis block has no Redis view in the rail', async ({ page, app }) => {
  await open(page, app, 'api');
  await expect(page.locator('.vbtn[data-view="api"]')).toBeVisible();
  await expect(page.locator('.vbtn[data-view="redis"]')).toHaveCount(0);
  await page.keyboard.press('6');
  await expect(page.locator('.pane[data-view="api"]')).toHaveClass(/show/);
});

test('#redis on a design with no Redis block opens Document', async ({ page, app }) => {
  await open(page, app, 'redis');
  await expect(page.locator('.pane[data-view="prose"]')).toHaveClass(/show/);
  await expect(page.locator('.vbtn[data-view="redis"]')).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toBe('#redis');
});
