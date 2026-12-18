// A bigger middle: zoom in every view, and the middle on the whole window (F), with the
// discussion's question under it.
// Run: bunx playwright test tests/ui/zoom.spec.ts
import type { Page } from '@playwright/test';
import { el, expect, open, test, type App } from './app.ts';

const M4 = 'sequence:booking#m4';
const VIEWS = [
  ['prose', 'prose:doc#p-sys'],
  ['flow', 'flow:user-booking#submit'],
  ['sequence', M4],
  ['er', 'erd:core#bookings'],
  ['api', 'openapi:api#postBookings'],
] as const;

const fits = (page: Page, width: number) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
const label = (page: Page) => page.locator('#zoomLabel');
/** Every view at one zoom, as if set before. */
const zoomAll = (page: Page, z: number) =>
  page.addInitScript(v => localStorage.setItem('sf-zoom', JSON.stringify(Object.fromEntries(['prose', 'flow', 'seq', 'er', 'api'].map(k => [k, v])))), z);
const still = (page: Page) => page.locator('#stage').evaluate(e => Promise.all(e.getAnimations({ subtree: true }).filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)));
const comment = (app: App, target: string) =>
  fetch(`${app.url}api/comments`, { method: 'POST', headers: { origin: new URL(app.url).origin, 'content-type': 'application/json' }, body: JSON.stringify({ target: [target], text: `on ${target}` }) });
async function start(page: Page) {
  await page.keyboard.press('d');
  await page.getByRole('button', { name: '談整份設計' }).click();
  await expect(page.locator('.side .dq')).toHaveCount(1);
}
const strip = (page: Page) => page.locator('#discStrip');

for (const width of [1440, 390]) {
  test(`${width} px: Document and API zoom their text, which wraps`, async ({ page, app }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const [hash, sel] of [['prose', '.pp'], ['api', '.osum']] as const) {
      await open(page, app, hash);
      await expect(page.locator(`.pane.show ${sel}`).first()).toBeVisible();
      await expect(label(page)).toHaveText('100%');
      const line = page.locator(`.pane.show ${sel}`).filter({ hasText: /\S/ }).first();
      const size = () => line.evaluate(e => {
        const r = document.createRange();
        // the text itself: a paragraph's own box is as high as all its lines
        r.selectNodeContents(document.createTreeWalker(e, NodeFilter.SHOW_TEXT).nextNode() ?? e);
        return r.getClientRects()[0]?.height ?? 0;
      });
      // the page draws once more when its event stream opens
      await expect.poll(size).toBeGreaterThan(0);
      const before = await size();
      for (let i = 0; i < 6; i++) await page.locator('[data-zoom="in"]').click();
      await expect(label(page)).toHaveText('200%');
      expect((await size()) / before).toBeCloseTo(2, 0);
      await fits(page, width);
      expect(await page.locator('#panes').evaluate(p => p.scrollWidth - p.clientWidth)).toBeLessThanOrEqual(0);
      for (const b of await page.locator('.pane.show').locator('.pp, .op, .pr > *').all()) {
        const r = await b.boundingBox();
        if (r) expect(r.x + r.width).toBeLessThanOrEqual(width);
      }
      for (let i = 0; i < 8; i++) await page.keyboard.press('-');
      await expect(label(page)).toHaveText('80%');
      await page.keyboard.press('0');
      await expect(label(page)).toHaveText('100%');
    }
    expect(app.errors).toEqual([]);
  });
}

test('a parameter row keeps its text inside the table at 200%', async ({ page, app }) => {
  await zoomAll(page, 2);
  await open(page, app, 'api');
  await expect(label(page)).toHaveText('200%');
  const over = await page.locator('.pane.show .ptab').evaluateAll(ts => ts.map(t => t.scrollWidth - t.clientWidth));
  expect(over.length).toBeGreaterThan(0);
  expect(Math.max(...over)).toBeLessThanOrEqual(0);
});

test('the wheel zooms Document where the pointer is', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await open(page, app, 'prose');
  const p = el(page, 'prose:doc#p-sys');
  await expect(() => p.scrollIntoViewIfNeeded({ timeout: 500 })).toPass();
  const a = (await p.boundingBox())!;
  await page.mouse.move(a.x + 40, a.y + 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -30);
  await page.keyboard.up('Control');
  await expect(label(page)).toHaveText('135%');
  expect(Math.abs((await p.boundingBox())!.y - a.y)).toBeLessThan(12);
});

test('a pinch on a trackpad, many small wheel steps, zooms a diagram in from Fit', async ({ page, app }) => {
  await open(page, app, 'er');
  await expect(page.locator('.pane.show svg.diagram:not(.ghost-svg)').first()).toBeVisible();
  await expect(label(page)).toHaveText(/^適合/);
  const width = () => page.locator('.pane.show svg.diagram:not(.ghost-svg)').first().evaluate(e => e.getBoundingClientRect().width);
  const before = await width();
  const box = (await page.locator('#panes').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.keyboard.down('Control');
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -2);
  await page.keyboard.up('Control');
  await expect(label(page)).not.toHaveText(/^適合/);
  expect(await width()).toBeGreaterThan(before * 1.1);
});

test('each view keeps its own zoom, also after a reload', async ({ page, app }) => {
  await open(page, app, 'prose');
  await page.keyboard.press('+');
  await page.keyboard.press('3');
  await page.keyboard.press('-');
  const seq = await label(page).textContent();
  await page.keyboard.press('5');
  await expect(label(page)).toHaveText('100%');
  await page.reload();
  await expect(page.locator('.pane.show .content')).not.toBeEmpty();
  await page.keyboard.press('1');
  await expect(label(page)).toHaveText('125%');
  await page.keyboard.press('3');
  await expect(label(page)).toHaveText(seq!);
  await page.keyboard.press('4');
  await expect(label(page)).toContainText('適合');
});

for (const max of [false, true]) {
  test(`at 150%${max ? ', maximised' : ''}: dots, the popover and the highlight sit on their element in all five views`, async ({ page, app }) => {
    for (const [, t] of VIEWS) expect((await comment(app, t)).ok).toBe(true);
    await zoomAll(page, 1.5);
    await open(page, app, 'prose');
    if (max) await page.keyboard.press('f');
    for (const [i, [, t]] of VIEWS.entries()) {
      await page.keyboard.press(String(i + 1));
      await expect(label(page)).toHaveText('150%');
      const e = el(page, t);
      await e.evaluate(x => x.scrollIntoView({ block: 'center', inline: 'center' }));
      await still(page);
      const spot = t === M4 ? e.locator('text.lbl') : e;
      const dot = page.locator('.pane.show .cdot');
      await expect(dot).toHaveCount(1);
      const right = async () => {
        // boundingBox() of an SVG text counts the outline round its letters
        const [d, b] = [(await dot.boundingBox())!, await spot.evaluate(x => x.getBoundingClientRect())];
        return [Math.round(d.x - (b.x + b.width)), Math.round(t === M4 ? d.y + d.height / 2 - (b.y + b.height / 2) : d.y - b.y)];
      };
      const [dx, dy] = await right();
      expect(Math.abs(dx! - (t === M4 ? 6 : -10)), `${t} x`).toBeLessThanOrEqual(2);
      expect(Math.abs(dy! - (t === M4 ? 0 : -10)), `${t} y`).toBeLessThanOrEqual(2);
      // the popover of a new comment, and the box round the element
      await page.keyboard.press('c');
      await (t === M4 ? spot : e).click({ position: t === M4 ? undefined : { x: 20, y: 12 } });
      const target = page.locator('.pane.show .hoverbox');
      // In a table or an operation the click may land on a part of it: the box is then inside.
      const off = async () => {
        const [h, b] = [(await target.boundingBox())!, (await e.boundingBox())!];
        const [l, u, r, d] = [h.x + 4 - b.x, h.y + 4 - b.y, b.x + b.width - (h.x + h.width - 4), b.y + b.height - (h.y + h.height - 4)];
        const part = t.startsWith('erd') || t.startsWith('openapi');
        return Math.max(...[l, u, r, d].map(v => (part ? Math.max(0, -v) : Math.abs(v))));
      };
      await expect.poll(off, `${t} box`).toBeLessThanOrEqual(2);
      const gap = async () => {
        const [h, pop] = [(await target.boundingBox())!, (await page.locator('#popover').boundingBox())!];
        return Math.min(Math.abs(pop.y - (h.y + h.height)), Math.abs(h.y - (pop.y + pop.height)), Math.abs(pop.x - (h.x + h.width)), Math.abs(h.x - (pop.x + pop.width)));
      };
      await expect.poll(gap, `${t} popover`).toBeLessThanOrEqual(12);
      await page.keyboard.press('Escape');
      await expect(page.locator('#popText')).not.toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator('body')).not.toHaveClass(/commenting/);
      if (max) await expect(page.locator('.top')).toBeHidden();
    }
    expect(app.errors).toEqual([]);
  });
}

test('dragging over an area of Document at 150% takes what is in the box', async ({ page, app }) => {
  await zoomAll(page, 1.5);
  await open(page, app, 'prose');
  await still(page);
  await expect(label(page)).toHaveText('150%');
  const a = (await el(page, 'prose:doc#p-goal').boundingBox())!;
  await page.keyboard.press('c');
  await page.mouse.move(a.x + 2, a.y - 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width - 2, a.y + a.height + 2, { steps: 5 });
  const box = (await page.locator('.selbox').boundingBox())!;
  expect(Math.abs(box.x - a.x - 2) + Math.abs(box.y - a.y + 2)).toBeLessThanOrEqual(2);
  await page.mouse.up();
  await expect(page.locator('#popTarget')).toContainText('讓想學手沖');
});

test('F: the middle takes the window, a diagram at Fit grows; Esc brings the scroll and the selection back', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await open(page, app);
  await still(page);
  const w = () => page.locator('.pane.show svg.diagram').evaluate(s => s.getBoundingClientRect().width);
  const before = await w();
  await el(page, M4).locator('text.lbl').click();
  await page.locator('#panes').evaluate(p => (p.scrollTop = 130));
  await page.keyboard.press('f');
  for (const s of ['.top', '.rail', '.side']) await expect(page.locator(s)).toBeHidden();
  expect((await page.locator('#panes').boundingBox())!.width).toBeGreaterThan(1390);
  expect(await w()).toBeGreaterThan(before * 1.3);
  await expect(page.locator('.view-head')).toContainText('Sequence');
  await expect(page.locator('#btnMax')).toContainText('離開');
  await page.keyboard.press('Escape');
  for (const s of ['.top', '.rail', '.side']) await expect(page.locator(s)).toBeVisible();
  expect(await page.locator('#panes').evaluate(p => p.scrollTop)).toBe(130);
  expect(await w()).toBe(before);
  await expect(el(page, M4)).toHaveClass(/selsrc/);
  await page.locator('#btnMax').click();
  await expect(page.locator('.side')).toBeHidden();
  await page.locator('#btnMax').click();
  await expect(page.locator('.side')).toBeVisible();
});

test('from the top of a view, F shows its top', async ({ page, app }) => {
  await open(page, app);
  await page.keyboard.press('f');
  expect(await page.locator('#panes').evaluate(p => p.scrollTop)).toBe(0);
});

test('Fit in the whole window stops at 200%', async ({ page, app }) => {
  await page.setViewportSize({ width: 2600, height: 900 });
  await open(page, app);
  await page.keyboard.press('f');
  await expect(label(page)).toHaveText('適合 200%');
});

test('maximised: 1 to 5 switch, a comment is saved there, hovering highlights; a side tab leaves', async ({ page, app }) => {
  await open(page, app);
  await page.keyboard.press('f');
  await el(page, M4).locator('text.lbl').hover();
  await expect(page.locator('#relHint')).toBeVisible();
  await page.keyboard.press('c');
  await el(page, M4).locator('text.lbl').click();
  await page.locator('#popText').fill('先看名額');
  await page.locator('#popText').press('Enter');
  await expect(page.locator('.pane.show .cdot')).toHaveCount(1);
  await expect(page.locator('.side')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('.side')).toBeHidden();
  await page.keyboard.press('4');
  await expect(page.locator('#viewTitle')).toHaveText('ER');
  for (const [key, tab] of [['d', '討論'], ['a', '對話']] as const) {
    await page.keyboard.press(key);
    await expect(page.locator('.side')).toBeVisible();
    await expect(page.locator('.tab.active')).toHaveText(tab);
    await page.locator('#viewTitle').click();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press('f');
    await expect(page.locator('.side')).toBeHidden();
  }
  // a comment's dot opens Comments, and its editor is on the element
  await page.keyboard.press('3');
  await page.locator('.pane.show .cdot').click();
  await expect(page.locator('.tab.active')).toContainText('評論');
  await expect(page.locator('.side')).toBeVisible();
  await expect(page.locator('#popText')).toHaveValue('先看名額');
  await expect(page.locator('#popover')).toBeInViewport();
});

test('maximised: a round is answered and sent from the strip, which shares the tab’s state', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 620 });
  await open(page, app);
  await start(page);
  await page.locator('.side .dq[data-q="race"] .dopt[data-o="tx"]').click();
  await page.keyboard.press('f');
  const s = strip(page);
  await expect(s).toContainText('最後一個名額');
  await expect(s).toContainText('靠什麼保證不會超收');
  await expect(s.locator('.dopt[data-o="tx"]')).toHaveAttribute('aria-checked', 'true');
  await expect(s.getByRole('button', { name: '上一題' })).toBeDisabled();
  const above = async (t: string) => {
    await expect(el(page, t)).toHaveClass(/lit/);
    await expect.poll(async () => {
      const [e, b, p] = [(await el(page, t).boundingBox())!, (await s.boundingBox())!, (await page.locator('#panes').boundingBox())!];
      return e.y + e.height <= b.y && e.y >= p.y;
    }).toBe(true);
  };
  await above(M4);
  await s.getByRole('button', { name: '決定，下一題' }).click();
  await expect(s).toContainText('重複預約');
  await expect(page.locator('#viewTitle')).toHaveText('ER');
  await s.locator('.dopt.own input').fill('用電話擋');
  await s.getByRole('button', { name: '決定，下一題' }).click();
  await above('flow:user-booking#done');
  await s.locator('.dopt[data-o="mail"]').click();
  // one line, and back
  await s.getByRole('button', { name: '收合' }).click();
  await expect(s.locator('.dopt')).toHaveCount(0);
  expect((await s.boundingBox())!.height).toBeLessThan(56);
  await s.getByRole('button', { name: '展開' }).click();
  // typing and leaving at once
  await s.getByRole('button', { name: '上一題' }).click();
  await s.locator('.dopt.own input').fill('用電話擋一下');
  await page.locator('#btnMax').click();
  await expect(s).toBeHidden();
  await page.keyboard.press('f');
  // the tab has the same answers
  await page.keyboard.press('Escape');
  await expect(s).toBeHidden();
  await expect(page.locator('.side .dq[data-q="dup"] .dopt.own input')).toHaveValue('用電話擋一下');
  await page.keyboard.press('f');
  await s.getByRole('button', { name: '決定，下一題' }).click();
  // what is left is a list, which is in the tab
  await expect(s).toBeHidden();
  await expect(page.locator('.toast')).toContainText('按 D');
  await page.keyboard.press('d');
  await expect(page.locator('#sideBody')).toContainText('確認信寄失敗');
  await expect(page.locator('.dstat')).toContainText('已決定 3');
  expect(app.errors).toEqual([]);
});

test('390 px: the maximised page, with a question open, does not scroll sideways', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, app);
  await start(page);
  await page.locator('#btnMax').click();
  for (const s of ['.top', '.rail', '.side']) await expect(page.locator(s)).toBeHidden();
  await expect(strip(page)).toBeVisible();
  for (const key of ['1', '2', '3', '4', '5']) {
    await page.keyboard.press(key);
    await fits(page, 390);
    expect((await page.locator('#panes').boundingBox())!.height).toBeGreaterThan(300);
    const b = (await strip(page).boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(844);
    const last = (await strip(page).getByRole('button', { name: '收合' }).boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(b.x + b.width);
  }
});
