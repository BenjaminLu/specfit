// Claude Code's own tools in Chat and Discuss: a step line per call, a card for a call auto mode asks
// about, and one for a call it refused. The agents are chat-agent.ts and discuss-agent.ts.
// Run: bunx playwright test tests/ui/agent-tools.spec.ts
import type { Page } from '@playwright/test';
import { expect, open, test } from './app.ts';

const input = (page: Page) => page.locator('#chatIn');
async function send(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press('Enter');
}

test('Chat shows the steps and an ask card; Allow collapses it to one line, and the call goes on', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'look up');
  const card = page.locator('#sideBody .perm:not(.done)');
  await expect(card).toBeVisible();
  await expect(card.locator('pre')).toHaveText('curl -s https://staging.example/refund');
  await expect(card.locator('.why')).toHaveText('It reaches an outside address.');
  await expect(card.locator('[data-perm="session"]')).toHaveText('這個對話都允許 curl');
  await expect(page.locator('#sideBody .working ~ .tl .t').first()).toContainText('網頁');
  await expect(page.locator('#sideBody .tl .t', { hasText: 'git log' })).toContainText('git');
  const answered = page.waitForRequest(r => r.url().endsWith('api/permission'));
  await card.locator('[data-perm="allow"]').click();
  expect((await answered).postDataJSON()).toMatchObject({ answer: 'allow' });
  await expect(page.locator('#sideBody .msg-a').last().locator('.reply')).toHaveText('answer: allow', { timeout: 20_000 });
  await expect(page.locator('#sideBody .working')).toHaveCount(0);
  await expect(page.locator('#sideBody .perm:not(.done)')).toHaveCount(0);
  // The finished reply keeps the steps and the answered card, folded.
  const steps = page.locator('#sideBody .msg-a').last().locator('details');
  await steps.locator('summary').click();
  await expect(steps.locator('.perm.done')).toHaveText(/✓ 已允許 · curl -s https:\/\/staging.example\/refund/);
  await expect(steps.locator('.tl .t')).toHaveCount(2);
  expect(app.errors).toEqual([]);
});

test.describe('in English', () => {
  test.use({ lang: 'en' });
  test('a browser read is a step "Browser" with its URL; an action asks with the whole call and no "for this conversation"', async ({ page, app }) => {
    await open(page, app);
    await send(page, 'browse');
    const card = page.locator('#sideBody .perm:not(.done)');
    await expect(card).toBeVisible();
    await expect(card.locator('.ph')).toContainText('The agent wants to act in your Chrome');
    await expect(card.locator('.ph')).toContainText('Specfit asks for every action');
    await expect(card.locator('pre')).toHaveText('click {\n  "uid": "1_7"\n}');
    await expect(card.locator('[data-perm="session"]')).toHaveCount(0);
    await expect(page.locator('#sideBody .tl .t', { hasText: 'wiki.example' }).locator('b')).toHaveText('Browser');
    await card.locator('[data-perm="deny"]').click();
    await expect(page.locator('#sideBody .msg-a').last().locator('.reply')).toHaveText('answer: deny', { timeout: 20_000 });
    expect(app.errors).toEqual([]);
  });
});

test('Deny answers the ask; the agent hears it', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'look up');
  await page.locator('#sideBody .perm [data-perm="deny"]').click();
  await expect(page.locator('#sideBody .msg-a').last().locator('.reply')).toHaveText('answer: deny', { timeout: 20_000 });
});

test("a refused call's card sends the person's allow as a new chat message", async ({ page, app }) => {
  await open(page, app);
  await send(page, 'blocked');
  await expect(page.locator('#sideBody .msg-a').last().locator('.reply')).toHaveText('I could not run it.', { timeout: 20_000 });
  const card = page.locator('#sideBody .perm.denied');
  await expect(card).toBeVisible();
  await expect(card.locator('pre')).toHaveText('rm -rf /tmp/x');
  await expect(card.locator('[data-perm]')).toHaveCount(1);
  // It survives a reload.
  await page.reload();
  await expect(card).toBeVisible();
  await card.locator('[data-perm="allow"]').click();
  await expect(page.locator('#sideBody .msg-u').last()).toHaveText('允許執行：`rm -rf /tmp/x`請再執行一次。');
  await expect(page.locator('#sideBody .perm.denied')).toHaveCount(0, { timeout: 20_000 });
  expect(app.errors).toEqual([]);
});

test('a refused call too long to show in full has no Allow, only Dismiss', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'too long');
  const card = page.locator('#sideBody .perm.denied');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.locator('[data-perm="allow"]')).toHaveCount(0);
  await expect(card).toContainText('太長');
  await card.locator('[data-perm="deny"]').click();
  await expect(page.locator('#sideBody .perm.denied')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('without a sandbox the chat says once that the agent has no shell, and the card is only dismissed', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'no shell');
  const card = page.locator('#sideBody .perm.denied');
  await expect(card).toContainText('沒有 shell', { timeout: 20_000 });
  await expect(card.locator('[data-perm="allow"]')).toHaveCount(0);
  await expect(card.locator('pre')).toHaveCount(0);
  await card.locator('[data-perm="deny"]').click();
  await expect(page.locator('#sideBody .perm.denied')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('without a node that runs the browser the chat says once what to install, and the card is only dismissed', async ({ page, app }) => {
  await open(page, app);
  await send(page, 'no browser');
  const card = page.locator('#sideBody .perm.denied');
  await expect(card).toContainText('沒有瀏覽器', { timeout: 20_000 });
  await expect(card).toContainText('Node.js 20.19+、22.12+ 或 23+');
  await expect(card).toContainText('Bun');
  await expect(card.locator('[data-perm="allow"]')).toHaveCount(0);
  await expect(card.locator('pre')).toHaveCount(0);
  await card.locator('[data-perm="deny"]').click();
  await expect(page.locator('#sideBody .perm.denied')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test.describe('Discuss', () => {
  test.use({ discuss: 'tools' });
  test('shows the steps and an ask card while the agent thinks; Allow collapses it', async ({ page, app }) => {
    await open(page, app, 'flow');
    await page.keyboard.press('d');
    await page.getByRole('button', { name: '談整份設計' }).click();
    const card = page.locator('#sideBody .perm:not(.done)');
    await expect(card).toBeVisible();
    await expect(card.locator('pre')).toHaveText('gh pr view 812 --comments');
    await expect(card.locator('[data-perm="session"]')).toHaveCount(0);
    await expect(page.locator('#sideBody .tl .t').first()).toContainText('網頁');
    await card.locator('[data-perm="allow"]').click();
    await expect(page.locator('#sideBody .perm.done')).toHaveText(/✓ 已允許 · gh pr view 812/);
    await expect(page.locator('.dstat')).toContainText('待決定 3', { timeout: 20_000 });
    await expect(page.locator('#sideBody .perm')).toHaveCount(0);
    expect(app.errors).toEqual([]);
  });
});
