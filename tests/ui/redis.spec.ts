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

  test('on a phone each key stands with its writers above and its readers below', async ({ page, app }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, app, 'redis');
    const card = page.locator('.pane.show .rs-key').filter({ has: page.locator(`[data-eid="${SEATS}"]`) });
    await expect(card).toBeVisible();
    const sides = card.locator('.rs-side');
    await expect(sides).toHaveCount(2);
    const key = (await el(page, SEATS).boundingBox())!;
    const above = (await sides.nth(0).boundingBox())!;
    const below = (await sides.nth(1).boundingBox())!;
    expect(above.y + above.height).toBeLessThanOrEqual(key.y + 1);
    expect(below.y).toBeGreaterThanOrEqual(key.y + key.height - 1);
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
