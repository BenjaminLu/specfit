// Apply comments through the agent CLI, on the page. Every round runs tests/fake-agent.ts
// (configured in the shared specfit.json); the real Claude Code never runs here.
// Run: bunx playwright test tests/ui/apply.spec.ts
import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type App, doc, el, expect, open, test, useFake } from './app.ts';

/** Adds a comment the way the page does (same origin), without clicking. */
async function seed(page: Page, target: string, text: string) {
  const r = await page.evaluate(
    async ([target, text]) => (await fetch('api/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target, text }) })).status,
    [target, text] as const,
  );
  expect(r).toBe(201);
}

const PROTO = [
  ['sequence:booking#m4', '送出前要先確認還有名額，滿了回 409'],
  ['erd:core#bookings', '要記錄預約狀態：pending / confirmed / cancelled'],
] as const;

async function seedTwo(page: Page, app: App) {
  for (const [t, x] of PROTO) await seed(page, t, x);
  await expect.poll(() => app.md()).toContain(PROTO[1][1]);
  await expect(page.locator('#applyCount')).toHaveText('2');
}

const writeConfig = (app: App, cfg: unknown) => writeFileSync(join(app.dir, '..', 'specfit.json'), JSON.stringify(cfg));
const strip = (page: Page) => page.locator('#status .agent');
const roundOver = (page: Page) => expect(strip(page)).toHaveCount(0, { timeout: 20_000 });

test('⇧A: progress strip with streamed lines, a live preview of the working copy, and comments added meanwhile wait for the next round', async ({ page, app }) => {
  useFake(app, 'two', { FAKE_STEP: '1500' });
  await open(page, app, 'sequence');
  await seedTwo(page, app);
  await page.keyboard.press('Shift+A');

  await expect(strip(page)).toContainText('agent 正在套用 2 則評論');
  await expect(page.locator('#btnApply')).toBeDisabled();
  await expect(page.locator('#agentLine')).toHaveText(/Edit design\.working\.md: m4/);

  // ruling 1: the diagrams redraw from the working copy, marked as a preview
  await expect(el(page, 'sequence:booking#m4')).toContainText('(seats checked)');
  await expect(el(page, 'sequence:booking#m4')).toHaveClass(/st-mod/);
  await expect(page.locator('#editPill')).toContainText('預覽：agent 正在改');
  await expect(page.locator('#stage')).toHaveClass(/editing/);
  expect(app.md()).not.toContain('(seats checked)');
  await expect(strip(page)).toBeVisible();

  // comment mode stays usable; the new comment waits for the next round
  await page.keyboard.press('c');
  await expect(page.locator('#modeBar')).toContainText('新評論會排進下一輪');
  await el(page, 'sequence:booking#m1').locator('text.lbl').click();
  await page.locator('#popText').fill('這一步要顯示剩餘名額');
  await page.locator('#popText').press('Enter');
  await expect.poll(() => app.md()).toContain('這一步要顯示剩餘名額');
  await page.keyboard.press('Escape');
  await expect(page.locator('#agentQ')).toHaveText('+1 排進下一輪');
  const queued = page.locator('.card.is-queued');
  await expect(queued).toHaveCount(1);
  await expect(queued.locator('.pill')).toHaveText('下一輪');
  await expect(page.locator('.card .pill', { hasText: '套用中…' })).toHaveCount(2);
  await expect(page.locator('.pane.show .cdot.queued')).toHaveCount(1);
  await expect(page.locator('.pane.show .cdot.applying')).toHaveCount(1);

  await roundOver(page);
  await expect(page.locator('#editPill')).toBeHidden();
  await expect(page.locator('#stage')).not.toHaveClass(/editing/);
  // the queued comment is the next round's
  await expect(page.locator('#applyCount')).toHaveText('1');
  const d = await doc(app);
  expect(d.history.map(h => h.note)).toEqual(['initial', 'comment c1', 'comment c2', 'comment c3', 'apply c2,c1']);
  expect(app.errors).toEqual([]);
});

test('previews never touch the side panel: an inline edit of a queued comment keeps its text, focus and the scroll', async ({ page, app }) => {
  useFake(app, 'two', { FAKE_STEP: '1500' });
  await open(page, app, 'sequence');
  await page.locator('.tab[data-tab="comments"]').click();
  for (let i = 1; i <= 8; i++) await seed(page, 'sequence:booking#m4', `第 ${i} 則：送出前要先確認還有名額`);
  await seed(page, ...PROTO[1]);
  await expect(page.locator('#applyCount')).toHaveText('9');
  await page.keyboard.press('Shift+A');
  await expect(strip(page)).toBeVisible();
  await seed(page, 'sequence:booking#m1', '下一輪：顯示剩餘名額');
  const queued = page.locator('.card.is-queued');
  await expect(queued).toHaveCount(1);
  const body = page.locator('#sideBody');
  await body.evaluate(b => (b.scrollTop = b.scrollHeight));
  const scroll = await body.evaluate(b => b.scrollTop);
  expect(scroll).toBeGreaterThan(100);
  await queued.locator('[data-edit]').click();
  const input = queued.locator('input.edit-in');
  await expect(input).toBeFocused();
  await input.fill('下一輪：顯示剩餘名額，滿了就灰掉');
  // two previews land while the captain types (one change, then two)
  await expect(page.locator('#editPill')).toContainText('目前 1 處改動');
  await expect(page.locator('#editPill')).toContainText('目前 2 處改動', { timeout: 5000 });
  await page.keyboard.type('按鈕');
  await expect(page.locator('.card.is-queued input.edit-in')).toBeFocused();
  await expect(page.locator('.card.is-queued input.edit-in')).toHaveValue('下一輪：顯示剩餘名額，滿了就灰掉按鈕');
  expect(await body.evaluate(b => b.scrollTop)).toBe(scroll);
  // a render that does redraw the side panel (another comment comes in) keeps the edit too
  await seed(page, 'sequence:booking#m2', '再一則');
  await expect(page.locator('.card.is-queued')).toHaveCount(2);
  await page.keyboard.type('！');
  await expect(page.locator('.card.is-queued input.edit-in')).toBeFocused();
  await expect(page.locator('.card.is-queued input.edit-in')).toHaveValue('下一輪：顯示剩餘名額，滿了就灰掉按鈕！');
  await page.keyboard.press('Enter');
  await expect.poll(() => app.md()).toContain('下一輪：顯示剩餘名額，滿了就灰掉按鈕！');
  expect(app.errors).toEqual([]);
});

test('after the round: mint / amber marks, the changes tab grouped by comment, a click jumps and pulses, Z and ⇧Z', async ({ page, app }) => {
  useFake(app, 'two');
  await open(page, app, 'sequence');
  await seedTwo(page, app);
  await page.keyboard.press('Shift+A');
  await roundOver(page);

  // the chat tab (open on load) keeps the round in the conversation; the Changes tab groups it by comment
  await expect(page.locator('.tab[data-tab="chat"]')).toHaveClass(/active/);
  await page.locator('.tab[data-tab="changes"]').click();
  await expect(el(page, 'sequence:booking#m4')).toHaveClass(/st-mod/);
  await expect(el(page, 'sequence:booking#m4')).toContainText('(seats checked)');
  const groups = page.locator('#sideBody .ch-group');
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).locator('.ch-src')).toContainText(PROTO[1][1]);
  await expect(groups.nth(0).locator('.ch.new')).toContainText('bookings.status');
  await expect(groups.nth(1).locator('.ch-src')).toContainText(PROTO[0][1]);
  await expect(groups.nth(1).locator('.ch.mod')).toHaveCount(1);
  await expect(page.locator('#sideBody .ch-head')).toContainText('撤銷這一輪');

  await groups.nth(0).locator('.ch.new').click();
  await expect(page).toHaveURL(/#er$/);
  await expect(el(page, 'erd:core#bookings.status')).toHaveClass(/st-new/);
  await expect(page.locator('.pane.show .fx-pulse')).toHaveCount(1);

  await page.keyboard.press('z');
  await expect.poll(() => app.md()).not.toContain('status varchar');
  await expect(el(page, 'erd:core#bookings.status')).toHaveCount(0);
  await page.keyboard.press('Shift+Z');
  await expect.poll(() => app.md()).toContain('status varchar');
  await expect(el(page, 'erd:core#bookings.status')).toHaveCount(1);
  expect(app.errors).toEqual([]);
});

test('a deletion shows a dashed ghost', async ({ page, app }) => {
  useFake(app, 'delete');
  await open(page, app, 'er');
  await seed(page, 'erd:core#bookings', '拿掉 bookings 表');
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  await roundOver(page);
  await expect(el(page, 'erd:core#bookings')).toHaveCount(0);
  await expect(page.locator('.pane.show .ghost-svg [data-geid="erd:core#bookings"]')).toHaveCount(1);
  // one ghost for the table (its fields go with it) and one for its relation
  await expect(page.locator('.pane.show .ghost-tag')).toHaveText(['已刪除', '已刪除']);
  await page.locator('.tab[data-tab="changes"]').click();
  await expect(page.locator('#sideBody .ch.del').first()).toContainText('bookings');
});

test('a second ⇧A while a round runs starts nothing: the server says busy and the page shows the queue', async ({ page, app }) => {
  useFake(app, 'two', { FAKE_STEP: '1000' });
  await open(page, app, 'sequence');
  await seedTwo(page, app);
  await page.keyboard.press('Shift+A');
  await expect(strip(page)).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('api/apply', { method: 'POST' })).status);
  expect(status).toBe(409);
  await page.keyboard.press('Shift+A');
  await expect(page.locator('.toast').last()).toContainText('這一輪還在跑');
  await roundOver(page);
  expect((await doc(app)).history.filter(h => h.note.startsWith('apply')).length).toBe(1);
});

const FAILURES: [string, string, Record<string, string>, (app: App) => Promise<void>, RegExp][] = [
  ['stale', 'comment-meanwhile', { FAKE_WAIT: '1500' }, async app => app.write(app.md().replace('付款、候補名單與取消預約不在這一版。', '我手改的一句')), /你在這一輪進行中改了 design\.md：你的修改保留了/],
  ['notLoggedIn', 'not-logged-in', {}, async () => {}, /沒有登入[\s\S]*claude, then \/login/],
  ['contract', 'rename', {}, async () => {}, /agent 沒照規則改[\s\S]*m4 was removed or renamed/],
  ['agent', 'crash', {}, async () => {}, /agent 中途出錯[\s\S]*boom/],
];

for (const [reason, mode, env, during, message] of FAILURES) {
  test(`failure ${reason}: the page says why, design.md and the comments stay as they were`, async ({ page, app }) => {
    useFake(app, mode, env);
    await open(page, app, 'sequence');
    await seed(page, 'sequence:booking#m4', '改一下這步');
    await expect(page.locator('#applyCount')).toHaveText('1');
    await page.keyboard.press('Shift+A');
    await expect(strip(page)).toBeVisible();
    await during(app);
    await roundOver(page);
    await expect(page.locator('#applyMsg')).toBeVisible();
    await expect(page.locator('#applyMsg')).toContainText(message);
    if (reason === 'notLoggedIn') await expect(page.locator('#applyMsg code')).toHaveText('claude, then /login');
    await expect(page.locator('#applyCount')).toHaveText('1');
    expect(app.md()).not.toContain('(seats checked)');
    if (reason === 'stale') expect(app.md()).toContain('我手改的一句');
  });
}

test('missingCli: the page names the CLI and how to log in', async ({ page, app }) => {
  writeConfig(app, { agent: { command: ['specfit-no-such-agent-cli'], loginHint: 'nope login' } });
  await open(page, app, 'sequence');
  await seed(page, 'sequence:booking#m4', '改一下這步');
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  await expect(page.locator('#applyMsg')).toContainText(/找不到 specfit-no-such-agent-cli[\s\S]*nope login/);
});

test('ruling 1: a failed round drops the preview and the page goes back to the committed version', async ({ page, app }) => {
  useFake(app, 'slow-rename', { FAKE_STEP: '1500' });
  await open(page, app, 'sequence');
  await seed(page, 'sequence:booking#m4', '改一下這步');
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  await expect(el(page, 'sequence:booking#m4')).toContainText('(seats checked)');
  await expect(page.locator('#editPill')).toContainText('預覽：agent 正在改');
  await roundOver(page);
  await expect(page.locator('#applyMsg')).toContainText('agent 沒照規則改');
  await expect(el(page, 'sequence:booking#m4')).not.toContainText('(seats checked)');
  await expect(el(page, 'sequence:booking#m4')).not.toHaveClass(/st-mod/);
  await expect(page.locator('#editPill')).toBeHidden();
});

test('a claude command without --restricted gets a warning on the page', async ({ page, app }) => {
  writeConfig(app, { agent: { command: ['claude', '-p', '--permission-mode', 'acceptEdits'] } });
  await open(page, app, 'sequence');
  await expect(page.locator('#agentWarn')).toContainText('--restricted');
});

test('a repo file that changes during a round with a confined agent: the round is saved and a strip names the file', async ({ page, app }) => {
  const { spawnSync } = await import('node:child_process');
  spawnSync('git', ['init', '-q', join(app.dir, '..', '..')]);
  // The fake writes design/stray.txt from its working dir, as the captain saving a file would.
  useFake(app, 'outside');
  await open(page, app, 'sequence');
  await seed(page, PROTO[0][0], PROTO[0][1]);
  await expect(page.locator('#applyCount')).toHaveText('1');
  await page.keyboard.press('Shift+A');
  await roundOver(page);
  await expect(page.locator('#roundWarn')).toBeVisible();
  await expect(page.locator('#roundWarn')).toContainText('design/coffee/ 以外的檔案在這一輪裡有改動，可能是你，也可能是 agent：design/stray.txt');
  await expect(page.locator('#applyMsg')).toBeHidden();
  expect(app.md()).toContain('(seats checked)');
  await page.locator('#roundWarn [data-warn-close]').click();
  await expect(page.locator('#roundWarn')).toBeHidden();
});
