// Chat as one continuous conversation, on the page: the queue, Stop, what a reply changed, the views
// following every edit, the wider panel and the install offer. The agent is chat-agent.ts.
// Run: bunx playwright test tests/ui/chat-session.spec.ts
import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doc, el, expect, open, test, type App } from './app.ts';

const input = (page: Page) => page.locator('#chatIn');
const last = (page: Page) => page.locator('#sideBody .msg-a').last();
const queue = (page: Page) => page.locator('#chatWait li .t');
const settled = (page: Page) => expect(page.locator('#sideBody .working')).toHaveCount(0, { timeout: 20_000 });
const pass = (app: App, n: number) => writeFileSync(join(app.dir, '..', '..', `gate-${n}`), '');
async function send(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press('Enter');
}
async function say(page: Page, text: string) {
  await send(page, text);
  await expect(page.locator('#sideBody .msg-u', { hasText: text })).toHaveCount(1);
  await settled(page);
}

test('messages sent while the agent works wait in order, with their element; one can be removed; the rest run one by one', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'wait 1');
  await expect(page.locator('#sideBody .working')).toBeVisible();
  await el(page, 'sequence:booking#m4').locator('text.lbl').click();
  await send(page, 'say one');
  await send(page, 'say two');
  await send(page, 'say three');
  await expect(queue(page)).toHaveText(['say one', 'say two', 'say three']);
  await expect(page.locator('#chatWait li .ctx').first()).toContainText('POST /bookings');
  await page.locator('#chatWait li', { hasText: 'say two' }).locator('button').click();
  await expect(queue(page)).toHaveText(['say one', 'say three']);
  await page.reload();
  await expect(queue(page)).toHaveText(['say one', 'say three']);
  pass(app, 1);
  await expect(page.locator('#sideBody .msg-u')).toContainText(['wait 1', 'say one', 'say three'], { timeout: 20_000 });
  await expect(last(page).locator('.reply')).toHaveText('three');
  await expect(page.locator('#chatWait')).toBeHidden();
  expect(app.errors).toEqual([]);
});

test('Stop and Esc in the empty input end the turn and hold the queue; Continue lets it go on', async ({ page, app }) => {
  await open(page, app);
  const md = app.md();
  await expect(page.locator('#chatStop')).toBeHidden();
  await send(page, 'steps');
  await expect(page.locator('#editPill')).toContainText('預覽');
  await send(page, 'say next');
  await input(page).fill('half a thought');
  await input(page).press('Escape');
  await expect(page.locator('#sideBody .working')).toBeVisible();
  await expect(input(page)).toHaveValue('half a thought');
  await input(page).fill('');
  const stop = page.waitForRequest(r => r.url().endsWith('api/chat/stop'));
  await input(page).press('Escape');
  expect((await stop).postDataJSON()).toEqual({ at: expect.stringMatching(/^\d{4}-/) });
  await expect(last(page).locator('.msg-stop')).toHaveText('停下來了。這一則回覆的改動都沒有留在設計裡。');
  expect(app.md()).toBe(md);
  await expect(page.locator('#editPill')).toBeHidden();
  await expect(page.locator('.cw-held')).toContainText('你停下了 agent');
  await expect(queue(page)).toHaveText(['say next']);
  await page.locator('.cw-held button').click();
  await expect(last(page).locator('.reply')).toHaveText('next');
  await expect(page.locator('#chatWait')).toBeHidden();

  await send(page, 'wait 8');
  await page.locator('#chatStop').click();
  await expect(last(page).locator('.msg-stop')).toBeVisible();
  await expect(page.locator('#chatStop')).toBeHidden();
  expect(app.errors).toEqual([]);
});

test('a failed message holds the queue and says so; New chat drops what waits and says how many', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'wait 1');
  await send(page, 'fail');
  await send(page, 'say a');
  await send(page, 'say b');
  await expect(queue(page)).toHaveCount(3);
  pass(app, 1);
  await expect(page.locator('.cw-held')).toContainText('上一則沒有成功', { timeout: 20_000 });
  await expect(queue(page)).toHaveText(['say a', 'say b']);
  await page.locator('[data-chat="new"]').click();
  await expect(page.locator('.chat-empty')).toBeVisible();
  await expect(page.locator('#chatWait')).toHaveText('開新對話時，丟掉了 2 則還在等的訊息。');
  await say(page, 'say hello');
  await expect(page.locator('#chatWait')).toBeHidden();
});

test('a refused message comes back into the input, before what was typed since', async ({ page, app }) => {
  await open(page, app);
  let release = () => {};
  const held = new Promise<void>(r => (release = r));
  await page.route('**/api/chat', async r => {
    if (r.request().method() !== 'POST') return r.continue();
    await held;
    await r.fulfill({ status: 500, body: 'not json' });
  });
  await send(page, 'first thought');
  await expect(input(page)).toHaveValue('');
  await input(page).fill('second');
  release();
  await expect(input(page)).toHaveValue('first thought\nsecond');
  await expect(page.locator('#chatSend')).toBeEnabled();
  // a suggestion leaves a draft alone
  await page.unroute('**/api/chat');
  await page.locator('.sug').last().click();
  await expect(page.locator('#sideBody .msg-u')).toHaveCount(1);
  await expect(input(page)).toHaveValue('first thought\nsecond');
});

test('every edit of a turn redraws all five views; view, zoom, scroll and a selection that was deleted are kept', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 620 });
  await open(page, app, 'flow');
  await el(page, 'flow:user-booking#pick').click();
  for (let i = 0; i < 5; i++) await page.keyboard.press('+');
  const panes = page.locator('#panes');
  await panes.evaluate(p => p.scrollTo(120, 40));
  const at = () => panes.evaluate(p => [p.scrollLeft, p.scrollTop]);
  const was = await at();
  expect(was[0]).toBeGreaterThan(0);
  const zoom = await page.locator('#zoomLabel').textContent();
  const inView = (v: string, t: string) => page.locator(`.pane[data-view="${v}"] [data-eid="${t}"]`);

  await send(page, 'steps');
  await expect(inView('flow', 'flow:user-booking#pick')).toHaveCount(0);
  await expect(page.locator('#ctxChips .cchip.sel')).toContainText('選時段');
  await expect(page.locator('#ctxChips .cchip.gone')).toHaveCount(0);
  pass(app, 1);
  await expect(inView('seq', 'sequence:booking#m4')).toContainText('POST /reservations');
  // the API view lacks that endpoint: both badges say so while the agent works
  await expect(page.locator('.vbtn[data-view="api"] .ib')).toBeVisible();
  pass(app, 2);
  await expect(inView('er', 'erd:core#bookings.party_size')).toHaveCount(1);
  await expect(inView('api', 'openapi:api#postBookings').first()).toContainText('含人數');
  await expect(inView('prose', 'prose:doc#p-out')).toHaveText('付款不在這一版。');
  await expect(page).toHaveURL(/#flow$/);
  await expect(page.locator('#zoomLabel')).toHaveText(zoom!);
  expect(await at()).toEqual(was);
  expect(app.md()).toContain('pick[選時段]');
  pass(app, 3);
  await settled(page);
  expect((await doc(app)).version).toBe(2);
  // kept for good now: the chip stays, says so, and does not go along
  await expect(page.locator('#ctxChips .cchip.gone')).toContainText('已刪除');
  const sent = page.waitForRequest(r => r.url().endsWith('api/chat') && r.method() === 'POST');
  await send(page, 'say ok');
  expect((await sent).postDataJSON()).not.toHaveProperty('target');
  expect(app.errors).toEqual([]);
});

test('what a reply changed: words for added, changed and removed; whole blocks and tables on one line; named after a reload too', async ({ page, app }) => {
  await open(page, app);
  await say(page, 'add waitlist');
  const rows = last(page).locator('.jl > *');
  await expect(rows).toHaveText([/^新增Sequence · waitlist$/, /^新增ER · waitlist_entries含 3 項$/]);
  await rows.first().click();
  await expect(page.locator('.pane.show .fx-pulse')).toHaveCount(1);
  await page.reload(); // the next message brings the design along again: a comment changes it
  await page.evaluate(() => fetch('api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'sequence:booking#m4', text: 'x' }) }));
  await say(page, 'drop waitlist');
  await expect(last(page)).toContainText('刪除 2');
  await expect(rows).toHaveText([/^刪除Sequence · waitlist$/, /^刪除ER · waitlist_entries含 3 項$/]);
  await expect(last(page).locator('.jl button')).toHaveCount(0);
  await page.reload();
  await expect(rows).toHaveText([/^刪除Sequence · waitlist$/, /^刪除ER · waitlist_entries含 3 項$/]);
  await page.locator('.msg-a [data-chat="undo"]').click();
  await expect.poll(() => app.md()).toContain('waitlist_entries');
  await expect(rows).toHaveCount(2);
});

test('while a removed step fades out, Fit is still a number, and zoom and F work', async ({ page, app }) => {
  await open(page, app, 'flow');
  await send(page, 'many');
  await expect(page.locator('.ghost-svg')).toHaveCount(3, { timeout: 10_000 }); // the step and its two edges
  const label = page.locator('#zoomLabel');
  await page.setViewportSize({ width: 1300, height: 900 });
  await expect(label).toHaveText(/^適合 \d+%$/);
  await page.waitForTimeout(150);
  await expect(page.locator('.ghost-svg')).toHaveCount(3);
  await expect(label).toHaveText(/^適合 \d+%$/);
  await input(page).press('Escape');
  await page.keyboard.press('+');
  await expect(label).toHaveText(/^\d+%$/);
  // the ghost has the size of the diagram it was cut from
  const scale = (s: string) => page.locator(s).first().evaluate(e => e.getBoundingClientRect().width / (e as SVGSVGElement).viewBox.baseVal.width);
  await expect.poll(() => scale('.pane.show .ghost-svg')).toBeCloseTo(await scale('.pane.show .content svg.diagram'), 2);
  await page.keyboard.press('-');
  await expect(label).toHaveText(/^適合 \d+%$/);
  await page.keyboard.press('f');
  await expect(label).toHaveText(/^適合 \d+%$/);
  expect(await page.evaluate(() => localStorage.getItem('sf-zoom'))).toBe('{"flow":null}');
  // the next turn's preview is not drawn under what the last one removed
  await page.keyboard.press('f');
  await send(page, 'hold');
  await expect(page.locator('#editPill')).toContainText('預覽');
  await expect(page.locator('.ghost-svg')).toHaveCount(0);
  await expect(label).toHaveText(/^適合 \d+%$/);
  expect(app.errors).toEqual([]);
});

test('no toast for a version the reply shows; another toast stays clear of the input', async ({ page, app }) => {
  await open(page, app);
  await say(page, 'rename');
  await expect(last(page).locator('.vchip')).toHaveText('v2');
  await page.waitForTimeout(200);
  await expect(page.locator('.toast')).toHaveCount(0);
  await last(page).locator('[data-chat="undo"]').click();
  const t = (await page.locator('.toast').boundingBox())!;
  const c = (await page.locator('#composer').boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(c.y);
});

test('a message another Specfit kept from starting is back in the held queue, with no failed reply', async ({ page, app }) => {
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(u: string | URL) {
        super(u);
        (window as unknown as { es: EventSource }).es = this;
      }
    };
  });
  const info = { mode: 'session', canInstall: false, queue: { items: [{ id: 'q1', text: 'say a', view: 'sequence', at: '2026-12-16T10:00:00Z' }], held: true, cleared: 0 } };
  await open(page, app);
  await page.route('**/api/chat', r => r.fulfill({ json: { conversation: null, lines: [], ...info } }));
  await page.evaluate(i => {
    const es = (window as unknown as { es: EventSource }).es;
    const fire = (type: string, data: unknown) => es.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
    fire('chat:queue', i);
    fire('chat:error', { reason: 'busy', detail: 'locked', line: null, loginHint: '', agent: 'Claude Code' });
  }, info);
  await expect(page.locator('.cw-held')).toContainText('另一個 Specfit 正在用這份設計');
  await expect(queue(page)).toHaveText(['say a']);
  await expect(page.locator('#sideBody .msg-a')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('a long list folds after eight, and one that was opened stays open', async ({ page, app }) => {
  await open(page, app);
  await say(page, 'many');
  const list = last(page).locator('.jl');
  // what was removed comes first, and is no link
  await expect(list.locator('> :first-child')).toHaveText(/刪除流程 · 選時段含 2 項/);
  await expect(list.locator('> div.del')).toHaveCount(1);
  await expect(list.locator('> button')).toHaveCount(7);
  await expect(list.locator('summary')).toHaveText('還有 5 處');
  await page.reload();
  // the removed step is named, though this page never drew it
  await expect(list.locator('> div.del')).toHaveText(/刪除流程 · 選時段含 2 項/);
  await list.locator('summary').click();
  await page.locator('#sideBody').evaluate(() => fetch('api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'sequence:booking#m4', text: 'x' }) }));
  await expect(page.locator('#tcComments')).toHaveText('1');
  await expect(list.locator('details')).toHaveAttribute('open', '');
});

test('a reply shows bold, lists and code, around links and code too, and nothing in it is markup', async ({ page, app }) => {
  await open(page, app);
  await say(
    page,
    'say **`GET /classes`** 和 **粗 <i>體</i>**：\n\n- **第一** 項 `a < b`\n- 看 `sequence:booking#m4`\n  - 裡面 <img src=x onerror=alert(1)>\n\n```json\n{ "a": "**no**" }\n```\n2 ** 3 ** 4 和 a*b*c',
  );
  const reply = last(page).locator('.reply');
  await expect(reply.locator('p b').first().locator('code')).toHaveText('GET /classes');
  await expect(reply.locator('p b').nth(1)).toHaveText('粗 <i>體</i>');
  await expect(reply.locator('li')).toHaveCount(3);
  await expect(reply.locator('li b')).toHaveText('第一');
  await expect(reply.locator('li.sub')).toHaveText('裡面 <img src=x onerror=alert(1)>');
  await expect(reply.locator('li .tlink')).toContainText('POST /bookings');
  await expect(reply.locator('pre')).toHaveText('{ "a": "**no**" }');
  await expect(reply.locator('p').last()).toHaveText('2 ** 3 ** 4 和 a*b*c');
  await expect(reply.locator('img, i')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('the panel widens by button, drag and keys; Fit follows, the width is kept, the middle keeps 420 px', async ({ page, app }) => {
  await open(page, app);
  const width = (s: string) => page.locator(s).first().evaluate(e => Math.round(e.getBoundingClientRect().width));
  const fit = async () => Number(/\d+/.exec((await page.locator('#zoomLabel').textContent())!)![0]);
  expect(await width('.side')).toBe(336);
  const fit0 = await fit();
  await page.locator('[data-side="wide"]').click();
  // Half the window, capped so the middle keeps 420 px beside the 264 px rail.
  const wide = 1440 - 32 - 32 - 264 - 420;
  expect(await width('.side')).toBe(wide);
  expect(await width('.stage')).toBeGreaterThanOrEqual(420);
  await expect.poll(fit).toBeLessThan(fit0);
  const over = () => page.locator('#panes').evaluate(p => p.scrollWidth - p.clientWidth);
  expect(await over()).toBeLessThanOrEqual(0);
  await page.reload();
  await expect(page.locator('.pane.show .content')).not.toBeEmpty();
  expect(await width('.side')).toBe(wide);
  await page.keyboard.press('f');
  expect(await width('.stage')).toBeGreaterThan(1300);
  await page.keyboard.press('f');
  expect(await width('.side')).toBe(wide);
  await page.setViewportSize({ width: 1180, height: 800 });
  await expect.poll(() => width('.side')).toBe(1180 - 32 - 32 - 264 - 420);
  expect(await width('.stage')).toBe(420);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => width('.side')).toBe(wide);
  await page.locator('[data-side="wide"]').click();
  expect(await width('.side')).toBe(336);

  const grip = page.locator('#sideGrip');
  await expect(grip).toHaveAttribute('role', 'separator');
  await grip.focus();
  await page.keyboard.press('ArrowLeft');
  expect(await width('.side')).toBe(360);
  await expect(grip).toHaveAttribute('aria-valuenow', '360');
  await page.keyboard.press('ArrowRight');
  expect(await width('.side')).toBe(336);
  const b = (await grip.boundingBox())!;
  await page.mouse.move(b.x + 8, b.y + 200);
  await page.mouse.down();
  await page.mouse.move(b.x - 92, b.y + 220, { steps: 5 });
  await page.mouse.up();
  expect(await width('.side')).toBe(436);
  await page.reload();
  await expect.poll(() => width('.side')).toBe(436);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(grip).toBeHidden();
  await expect(page.locator('[data-side="wide"]')).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(app.errors).toEqual([]);
});

test.describe('without the SDK', () => {
  test.use({ discuss: 'absent' });

  test('one line offers the install and goes when it is done', async ({ page, app }) => {
    await open(page, app);
    const offer = page.locator('.cw-offer');
    await expect(offer).toContainText('讓對話連續不斷');
    await offer.locator('[data-chat="install"]').click();
    await expect(offer).toContainText('安裝中');
    await expect(offer).toHaveCount(0);
    await expect(page.locator('.chat-empty')).toContainText('改名、刪除或重組');
    await say(page, 'say hello');
  });

  test('the offer can be closed for good', async ({ page, app }) => {
    await open(page, app);
    await page.locator('[data-chat="nooffer"]').click();
    await expect(page.locator('.cw-offer')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.chat-empty')).toBeVisible();
    await expect(page.locator('.cw-offer')).toHaveCount(0);
  });
});

test.describe('with an install from before the browser', () => {
  test.use({ discuss: 'old' });

  test('the offer says why, and comes back even when the first one was closed', async ({ page, app }) => {
    await page.addInitScript(() => localStorage.setItem('sf-chat-install', 'off'));
    await open(page, app);
    const offer = page.locator('.cw-offer');
    await expect(offer).toContainText('Chrome');
    await expect(offer).toContainText('chrome-devtools-mcp');
    await offer.locator('[data-chat="install"]').click();
    await expect(offer).toHaveCount(0);
  });
});

test.describe('in English', () => {
  test.use({ lang: 'en' });

  test('the queue, the held line, Stop and the empty state', async ({ page, app }) => {
    await open(page, app);
    await expect(page.locator('.cw-offer')).toHaveCount(0);
    await expect(page.locator('.chat-empty')).toContainText('Larger changes work too');
    await expect(page.locator('.sug').last()).toContainText('in every view');
    await send(page, 'wait 1');
    await send(page, 'say a');
    await expect(page.locator('.cw-h')).toHaveText('Waiting · 1');
    await page.getByRole('button', { name: 'Stop the agent' }).click();
    await expect(page.locator('.cw-held')).toContainText('You stopped the agent, so these wait for you.');
    await expect(page.locator('.msg-stop')).toHaveText('Stopped. Nothing of this reply was kept in the spec.');
    await page.getByRole('button', { name: 'Remove: say a' }).click();
    await expect(page.locator('#chatWait')).toBeHidden();
    await say(page, 'rename');
    await expect(last(page).locator('.jl button')).toHaveText(/^Changed/);
  });
});
