// Chat with the agent beside the diagrams (spec §5.6), on the page. Every round runs
// tests/fake-agent.ts (through tests/bin/claude); the real Claude Code never runs here.
// Run: bunx playwright test tests/ui/chat.spec.ts
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { doc, el, expect, open, test, useFake } from './app.ts';

const input = (page: Page) => page.locator('#chatIn');
const lastAgent = (page: Page) => page.locator('#sideBody .msg-a').last();
const settled = (page: Page) => expect(page.locator('#sideBody .working')).toHaveCount(0, { timeout: 20_000 });

/** Selects m4 (App → Booking API: POST /bookings) in the sequence view. */
async function selectM4(page: Page) {
  await el(page, 'sequence:booking#m4').locator('text.lbl').click();
  await expect(page.locator('#ctxChips .cchip.sel')).toContainText('POST /bookings');
}

async function send(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press('Enter');
}

test('the 對話 tab is open on load; A focuses the input; ⇧A applies comments', async ({ page, app }) => {
  useFake(app, 'happy');
  await open(page, app, 'sequence');
  await expect(page.locator('.tab[data-tab="chat"]')).toHaveClass(/active/);
  await expect(page.locator('#composer')).toBeVisible();
  await expect(page.locator('.chat-empty')).toContainText('直接跟 agent 說');
  await expect(page.locator('#ctxChips')).toContainText('視圖 · Sequence');
  await page.locator('.tab[data-tab="comments"]').click();
  await expect(page.locator('#composer')).toBeHidden();
  await page.keyboard.press('a');
  await expect(page.locator('.tab[data-tab="chat"]')).toHaveClass(/active/);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('');
  await input(page).press('Escape');
  await expect(input(page)).not.toBeFocused();
  await page.evaluate(async () => {
    await fetch('/api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'sequence:booking#m4', text: '送出前要先確認還有名額，滿了回 409' }) });
  });
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  await expect.poll(async () => (await doc(app)).history.at(-1)!.note, { timeout: 20_000 }).toBe('apply c1');
  expect(app.errors).toEqual([]);
});

test('an edit: the chip names the selection, the user bubble shows it, lines stream under the edit pill; the reply lists the changes, a click jumps, 撤銷 restores', async ({ page, app }) => {
  useFake(app, 'chat-edit', { FAKE_STEP: '2000' });
  await open(page, app, 'sequence');
  const v0 = (await doc(app)).version;
  await selectM4(page);
  await expect(el(page, 'sequence:booking#m4')).toHaveClass(/selsrc/);
  await send(page, '名額滿了要回 409');

  const user = page.locator('#sideBody .msg-u').last();
  await expect(user).toContainText('名額滿了要回 409');
  await expect(user.locator('.ctx')).toContainText('POST /bookings');
  await expect(input(page)).toHaveValue('');
  await expect(page.locator('#editPill')).toContainText('Claude Code · Opus 正在修改');
  await expect(page.locator('#editPill')).toContainText('design.md');
  await expect(page.locator('#stage')).toHaveClass(/editing/);
  await expect(page.locator('#liveLine')).toHaveText('Read design.working.md');
  await expect(page.locator('#btnApply')).toBeDisabled();
  // the working copy is drawn while the agent works
  await expect(page.locator('#editPill')).toContainText('預覽：agent 正在改');
  await expect(page.locator('#liveLine')).toHaveText('Edit design.working.md');
  expect(app.md()).not.toContain('(seats checked)');

  await settled(page);
  await expect(page.locator('#editPill')).toBeHidden();
  const reply = lastAgent(page);
  await expect(reply.locator('.reply')).toContainText('先確認名額，滿了回 409');
  await expect(reply.locator('.reply')).not.toContainText('collateral:');
  await expect(reply.locator('.vchip')).toHaveText(`v${v0 + 1}`);
  await expect(reply.locator('summary')).toHaveText('Opus · 4 個步驟');
  await expect(page.locator('.tab[data-tab="chat"]')).toHaveClass(/active/);
  expect(app.md()).toContain('(seats checked)');
  await expect(el(page, 'sequence:booking#m4')).toHaveClass(/st-mod/);

  // the change list jumps and pulses
  await page.locator('.vbtn[data-view="flow"]').click();
  await expect(page).toHaveURL(/#flow$/);
  const change = reply.locator('.jl button', { hasText: 'POST /bookings' });
  await expect(change).toHaveCount(1);
  await change.click();
  await expect(page).toHaveURL(/#sequence$/);
  await expect(page.locator('.pane.show .fx-pulse')).toHaveCount(1);
  // a target in the reply is a link to it too
  await expect(reply.locator('.tlink')).toHaveText('App → Booking API: POST /bookings (seats checked)');

  await reply.locator('[data-chat="undo"]').click();
  await expect.poll(() => app.md()).not.toContain('(seats checked)');
  await expect(el(page, 'sequence:booking#m4')).not.toContainText('(seats checked)');
  await expect(reply.locator('[data-chat="undo"]')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('a question reply makes no new version; resolving targets in it are links', async ({ page, app }) => {
  useFake(app, 'chat-answer');
  await open(page, app, 'api');
  const before = await doc(app);
  await page.locator('.pane.show [data-eid="openapi:api#postBookings"] .opath').first().click();
  await expect(page.locator('#ctxChips .cchip.sel')).toContainText('POST');
  await send(page, '這支 API 牽動哪些地方？');
  await settled(page);
  const reply = lastAgent(page);
  await expect(reply.locator('.reply')).toContainText('牽動');
  await expect(reply.locator('.tlink')).toHaveCount(4);
  await expect(reply).toContainText('openapi:api#nope');
  // **bold** is bold; a label the agent repeats after the link is not shown twice
  await expect(reply.locator('.reply b')).toHaveText('呼叫點');
  await expect(reply.locator('.reply')).toContainText('呼叫點：App → Booking API: POST /bookings。');
  await expect(reply.locator('.vchip')).toHaveCount(0);
  const after = await doc(app);
  expect(after.version).toBe(before.version);
  expect(after.history.length).toBe(before.history.length);
  await reply.locator('.tlink').nth(1).click();
  await expect(page).toHaveURL(/#sequence$/);
  await expect(page.locator('.pane.show .fx-pulse')).toHaveCount(1);
  expect(app.errors).toEqual([]);
});

test('an apply round appears in the conversation', async ({ page, app }) => {
  useFake(app, 'happy');
  await open(page, app, 'sequence');
  await page.evaluate(async () => {
    await fetch('/api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'sequence:booking#m4', text: '送出前要先確認還有名額' }) });
  });
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  const user = page.locator('#sideBody .msg-u.apply');
  await expect(user).toContainText('套用 1 則評論');
  await expect(user.locator('.ctx')).toHaveText('評論 #1');
  await settled(page);
  await expect(page.locator('#status .agent')).toHaveCount(0, { timeout: 20_000 });
  const reply = lastAgent(page);
  await expect(reply).toContainText('套用了 1 則評論，修改 1');
  await expect(reply.locator('.vchip')).toHaveText(`v${(await doc(app)).version}`);
  await expect(page.locator('.tab[data-tab="chat"]')).toHaveClass(/active/);
});

test('reload keeps the conversation; 新對話 clears it and the design is unchanged', async ({ page, app }) => {
  useFake(app, 'chat-answer');
  await open(page, app, 'sequence');
  await selectM4(page);
  await send(page, '這支 API 牽動哪些地方？');
  await settled(page);
  await page.reload();
  await expect(page.locator('#sideBody .msg-u')).toHaveCount(1);
  await expect(page.locator('#sideBody .msg-u')).toContainText('這支 API 牽動哪些地方？');
  await expect(lastAgent(page).locator('.reply')).toContainText('牽動');
  const md = app.md();
  await page.locator('[data-chat="new"]').click();
  await expect(page.locator('#sideBody .msg-u')).toHaveCount(0);
  await expect(page.locator('.chat-empty')).toBeVisible();
  await page.reload();
  await expect(page.locator('.chat-empty')).toBeVisible();
  expect(app.md()).toBe(md);
});

test('the model menu lists Opus / Sonnet / Haiku and Codex; Haiku survives a reload and runs the next reply', async ({ page, app }) => {
  const argv = join(app.dir, '..', '..', 'argv.json');
  useFake(app, 'chat-answer', { FAKE_ARGV: argv });
  await open(page, app, 'sequence');
  const head = page.locator('.chat-head .model');
  await expect(head).toContainText('Claude Code · Opus');
  await head.click();
  const menu = page.locator('.mmenu');
  await expect(menu.locator('.mh')).toHaveText(['Claude Code', 'Codex']);
  await expect(menu.locator('button b')).toHaveText(['Opus', 'Sonnet', 'Haiku', '預設模型']);
  await expect(menu.locator('button[aria-checked="true"] b')).toHaveText('Opus');
  await expect(menu).toContainText('最快，適合小改和問答');
  expect(await menu.innerText()).not.toMatch(/價|費|token|cost|price|\$/i);
  await menu.locator('button', { hasText: 'Haiku' }).click();
  await expect(menu).toHaveCount(0);
  await expect(head).toContainText('Claude Code · Haiku');
  expect(JSON.parse(readFileSync(join(app.dir, 'specfit.json'), 'utf8')).agent.model).toBe('haiku');
  await page.reload();
  await expect(page.locator('.chat-head .model')).toContainText('Claude Code · Haiku');
  await send(page, '摘要一下這份設計');
  await settled(page);
  await expect(lastAgent(page).locator('summary')).toHaveText(/^Haiku · /);
  expect(JSON.parse(readFileSync(argv, 'utf8'))).toEqual(['--restricted', '--model', 'haiku']);
  expect(app.errors).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) {
  test(`390 px, ${theme}: no horizontal scroll and no console errors with a conversation`, async ({ page, app }) => {
    useFake(app, 'chat-edit');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(t => localStorage.setItem('sf-theme', t), theme);
    await open(page, app, 'sequence');
    await selectM4(page);
    await send(page, '名額滿了要回 409');
    await settled(page);
    await expect(lastAgent(page).locator('.vchip')).toBeVisible();
    await page.locator('.chat-head .model').click();
    await expect(page.locator('.mmenu')).toBeVisible();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
    expect(app.errors).toEqual([]);
  });
}

test('a failed chat round says why in the conversation and leaves design.md alone', async ({ page, app }) => {
  useFake(app, 'rename');
  await open(page, app, 'sequence');
  const md = app.md();
  await selectM4(page);
  await send(page, '把這步改一下');
  await settled(page);
  await expect(lastAgent(page).locator('.msg-err')).toContainText(/agent 沒照規則改[\s\S]*m4 was removed or renamed/);
  expect(app.md()).toBe(md);
});
