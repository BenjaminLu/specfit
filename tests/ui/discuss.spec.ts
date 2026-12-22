// The Discuss tab: the agent asks, the person decides, the decisions become comments.
// The agent is tests/ui/discuss-agent.ts; the real Claude Code never runs here.
// Run: bunx playwright test tests/ui/discuss.spec.ts
import type { Page } from '@playwright/test';
import { el, expect, open, test, useFake, type App } from './app.ts';

const M4 = 'sequence:booking#m4';
const body = (page: Page) => page.locator('#sideBody');
const foot = (page: Page) => page.locator('#discFoot');
const card = (page: Page, id: string) => page.locator(`.dq[data-q="${id}"]`);
/** Turns to a question of the round: the tab shows one at a time. */
async function turn(page: Page, q: string) {
  const at = card(page, q);
  const step = (a: string) => page.locator(`.dnav [data-disc="${a}"]:enabled`);
  await expect(page.locator('.dq')).toHaveCount(1);
  while (!(await at.count()) && (await step('prev').count())) await step('prev').click();
  while (!(await at.count()) && (await step('next').count())) await step('next').click();
  await expect(at).toBeVisible();
}
const round = (page: Page, n: number) => expect(page.locator('.dstat')).toContainText(new RegExp(`(待決定|Open) ${n}`));
/** The talk about the question at hand, beside the panel. */
const talkBox = (page: Page) => page.locator('#discTalk');
async function pick(page: Page, q: string, o: string) {
  await turn(page, q);
  await card(page, q).locator(`.dopt[data-o="${o}"]`).click();
}
const own = (page: Page, q: string) => card(page, q).locator('.dopt.own input');
const lit = (page: Page, target: string) => expect(page.locator(`.pane.show [data-eid="${target}"].lit`).first()).toBeVisible();
const stat = (page: Page) => page.locator('.dstat');
const state = async (app: App) => (await (await fetch(`${app.url}api/discuss`)).json()) as { busy: boolean; discussion: { round: number; decisions: { status: string }[] } };

async function start(page: Page, app: App) {
  await open(page, app, 'flow');
  await page.keyboard.press('d');
  await page.getByRole('button', { name: '談整份設計' }).click();
  await round(page, 3);
}
/** An item of the list of what the agent would settle itself. */
const item = (page: Page, title: string) => page.locator('.dpi', { hasText: title });
/** Picks for the first round, sent; what `mail` brings up comes in the agent's list. */
async function firstRound(page: Page) {
  await pick(page, 'race', 'tx');
  await pick(page, 'dup', 'uniq');
  await pick(page, 'mail', 'mail');
  await foot(page).getByRole('button', { name: '決定，下一題' }).click();
  await expect(item(page, '確認信寄失敗')).toBeVisible();
}
/** The list accepted as it is, which makes the drafts. */
async function toTheEnd(page: Page) {
  await firstRound(page);
  await foot(page).getByRole('button', { name: '照這樣定，整理成評論 (4)' }).click();
  await expect(page.locator('.ddraft')).toHaveCount(4);
}

test('D opens the tab; a start asks, and lights up what the first question is about', async ({ page, app }) => {
  const before = app.md();
  await open(page, app, 'flow');
  await expect(page.locator('.tab.active')).toHaveText('對話');
  await page.keyboard.press('d');
  await expect(page.locator('.tab.active')).toHaveText('討論');
  await expect(body(page)).toContainText('不需要 API key');
  await page.getByRole('button', { name: '談整份設計' }).click();
  await expect(page.locator('.vbtn.active')).toHaveAttribute('data-view', 'seq');
  await lit(page, M4);
  // the part is explained before the question, and the recommended option is first
  const c = card(page, 'race');
  expect((await c.locator('.dwhy').boundingBox())!.y).toBeLessThan((await c.locator('.dq-t').boundingBox())!.y);
  await expect(c.locator('.dopt').first()).toContainText('建議');
  // an option lights up what it would touch, and the view stays
  await c.locator('.dopt[data-o="tx"]').hover();
  await lit(page, 'sequence:booking#m5');
  await c.locator('.dopt[data-o="over"]').focus();
  await expect(page.locator('.pane.show .lit')).toHaveCount(0);
  await expect(page.locator('.vbtn.active')).toHaveAttribute('data-view', 'seq');
  // another question: its view
  await turn(page, 'dup');
  await card(page, 'dup').locator('.dloc').click();
  await expect(page.locator('.vbtn.active')).toHaveAttribute('data-view', 'er');
  await page.mouse.move(700, 5);
  await lit(page, 'erd:core#bookings');
  await page.locator('.tab[data-tab="chat"]').click();
  await expect(page.locator('.lit')).toHaveCount(0);
  expect(app.md()).toBe(before);
  expect(app.errors).toEqual([]);
});

test('pick one, type one, skip one: the round is sent, and the counts follow', async ({ page, app }) => {
  await start(page, app);
  await expect(stat(page)).toContainText('待決定 3');
  await expect(foot(page).getByRole('button', { name: '決定，下一題' })).toBeDisabled();
  await pick(page, 'race', 'tx');
  await turn(page, 'dup');
  await own(page, 'dup').fill('用電話擋');
  await turn(page, 'mail');
  await card(page, 'mail').getByRole('button', { name: '先跳過' }).click(); // the last one: all three go
  await expect(stat(page)).toContainText('已決定 2');
  await expect(stat(page)).toContainText('跳過 1');
  await expect(body(page)).toContainText('用電話擋');
  await body(page).getByRole('button', { name: '現在談' }).click();
  await expect(card(page, 'mail')).toBeVisible();
  expect(app.errors).toEqual([]);
});

test.describe(() => {
  test.use({ discuss: 'thinking' });
  test('asking about a question first: the answer is on that card, nothing is decided, the rest is kept', async ({ page, app }) => {
    await start(page, app);
    await pick(page, 'race', 'tx');
    await turn(page, 'dup');
    await card(page, 'dup').getByRole('button', { name: '還不確定？先討論這一題' }).click();
    const q = talkBox(page).locator('.dask input');
    await expect(q).toBeFocused();
    await q.fill('什麼是 <b>唯一</b>？');
    await q.press('Enter');
    await expect(talkBox(page).locator('.dans')).toContainText('你問：什麼是 <b>唯一</b>？');
    await expect(talkBox(page).locator('.dans')).toBeInViewport();
    // the other cards can be filled in meanwhile; sending waits
    await turn(page, 'mail');
    await own(page, 'mail').fill('寄簡訊');
    await expect(foot(page).getByRole('button', { name: '決定，下一題' })).toHaveCount(0);
    await expect(foot(page).getByRole('button', { name: '決定，下一題' })).toBeEnabled();
    await expect(own(page, 'mail')).toHaveValue('寄簡訊');
    await expect(own(page, 'mail')).toBeFocused();
    await expect(talkBox(page).locator('.dans')).toHaveCount(0); // this question has no talk yet
    await turn(page, 'dup');
    await expect(talkBox(page).locator('.dans')).toContainText('沒有任何唯一限制');
    await expect(stat(page)).toContainText('待決定 3');
    expect(app.errors).toEqual([]);
  });
});

test('acting on another question brings the middle to it, once; typing and hovering do not', async ({ page, app }) => {
  await start(page, app);
  const view = (v: string) => expect(page.locator('.vbtn.active')).toHaveAttribute('data-view', v);
  await view('seq');
  await turn(page, 'dup');
  await view('er');
  await card(page, 'dup').locator('.dopt').first().hover();
  await pick(page, 'dup', 'party');
  await view('er');
  await lit(page, 'erd:core#bookings');
  await turn(page, 'mail');
  await own(page, 'mail').click();
  await view('flow');
  await lit(page, 'flow:user-booking#done');
  await page.keyboard.press('Escape');
  await page.keyboard.press('5');
  await own(page, 'mail').click();
  await page.keyboard.type('寄簡訊');
  await view('api');
  await pick(page, 'mail', 'look');
  await view('api');
  await turn(page, 'race');
  await card(page, 'race').getByRole('button', { name: '還不確定？先討論這一題' }).click();
  await view('seq');
  expect(app.errors).toEqual([]);
});

test('what is not sent yet survives a reload and a change of language, and goes once sent', async ({ page, app }) => {
  await start(page, app);
  await pick(page, 'race', 'tx');
  await turn(page, 'dup');
  await own(page, 'dup').fill('用電話擋');
  const back = async () => {
    await expect(page.locator('.pane.show .content')).not.toBeEmpty();
    await page.keyboard.press('d');
  };
  await page.reload();
  await back();
  await turn(page, 'race');
  await expect(card(page, 'race').locator('.dopt[data-o="tx"]')).toHaveAttribute('aria-checked', 'true');
  await turn(page, 'dup');
  await expect(own(page, 'dup')).toHaveValue('用電話擋');
  await page.locator('#lang').selectOption('en');
  await expect(page.locator('#btnComment')).toContainText('Comment');
  await back();
  await turn(page, 'dup');
  await expect(own(page, 'dup')).toHaveValue('用電話擋');
  await turn(page, 'mail');
  await card(page, 'mail').getByRole('button', { name: 'Skip for now' }).click();
  await expect(foot(page).getByRole('button', { name: /Turn into comments/ })).toBeEnabled();
  await foot(page).getByRole('button', { name: /Turn into comments/ }).click();
  await page.locator('.ddraft textarea').first().fill('my own words');
  await page.locator('.ddraft').nth(1).getByRole('button', { name: 'Delete' }).click();
  await page.reload();
  await back();
  await expect(page.locator('.ddraft')).toHaveCount(1);
  await expect(page.locator('.ddraft textarea')).toHaveValue('my own words');
  await foot(page).getByRole('button', { name: 'Add comments (1)' }).click();
  await expect(page.locator('#sideBody .card')).toHaveCount(1);
  await page.reload();
  await back();
  await expect(body(page).locator('.ddec')).toHaveCount(3);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('sf-discuss')))).toEqual([]);
});

test.describe(() => {
  test.use({ discuss: 'thinking' });
  test('sent from the keyboard: the focus goes to the list that comes back, which is announced', async ({ page, app }) => {
    await start(page, app);
    for (const q of ['race', 'dup', 'mail']) {
      await card(page, q).locator('.dopt').first().click();
      if (q !== 'mail') await foot(page).getByRole('button', { name: /決定，下一題|Decide, next question/ }).click();
    }
    await foot(page).getByRole('button', { name: '決定，下一題' }).focus();
    await page.keyboard.press('Enter');
    await expect(item(page, '確認信寄失敗').locator('[data-disc="item"]')).toBeFocused();
    await expect(page.locator('#discSay')).toContainText('一張清單等你看過，共 1 項');
    await expect(page.locator('#discSay')).toHaveAttribute('aria-live', 'polite');
  });
});

test.describe(() => {
  test.use({ discuss: 'askfail' });
  test('a question asked back that fails: the error and Try again are on its card; a composing Enter does not send', async ({ page, app }) => {
    await start(page, app);
    await turn(page, 'dup');
    await card(page, 'dup').getByRole('button', { name: '還不確定？先討論這一題' }).click();
    const q = talkBox(page).locator('.dask input');
    await q.fill('為什麼？');
    await q.evaluate(i => i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })));
    await page.waitForTimeout(200);
    await expect(q).toHaveValue('為什麼？');
    await q.press('Enter');
    await expect(talkBox(page).locator('.derr')).toContainText('It broke');
    await expect(page.locator('.derr')).toHaveCount(1);
    await talkBox(page).getByRole('button', { name: '再試一次' }).click();
    await expect(talkBox(page).locator('.dans')).toContainText('沒有任何唯一限制');
    await expect(page.locator('.derr')).toHaveCount(0);
  });
});

test('what is left comes as one list: an item can be talked over, changed or left open, the rest is accepted, and then it ends', async ({ page, app }) => {
  await start(page, app);
  await firstRound(page);
  const fail = item(page, '確認信寄失敗');
  await expect(page.locator('.dq')).toHaveCount(0);
  await expect(fail).toContainText('算，背景重試 3 次');
  // opened, it is a question like any other, and the talk keeps it in the list
  await fail.getByRole('button', { name: /改或討論/ }).click();
  await expect(card(page, 'fail').locator('.dopt').first()).toHaveAttribute('aria-checked', 'true');
  await card(page, 'fail').getByRole('button', { name: '還不確定？先討論這一題' }).click();
  await talkBox(page).locator('[data-disc="quick"]').first().click();
  await expect(talkBox(page)).toContainText('放在背景寄');
  await card(page, 'fail').locator('.dopt[data-o="roll"]').click();
  await fail.getByRole('button', { name: /^收起：/ }).click();
  await expect(fail).toContainText('你改的');
  await expect(fail).toContainText('不算，整筆取消');
  // left open: nothing of it becomes a comment
  await fail.getByRole('button', { name: /改或討論/ }).click();
  await card(page, 'fail').getByRole('button', { name: '先不定' }).click();
  await expect(fail).toHaveClass(/skip/);
  await expect(foot(page).getByRole('button', { name: '這些都先不定' })).toBeEnabled();
  await fail.getByRole('button', { name: /改或討論/ }).click();
  await card(page, 'fail').locator('.dopt[data-o="roll"]').click();
  await foot(page).getByRole('button', { name: '照這樣定，整理成評論 (4)' }).click();
  await expect(page.locator('.ddraft textarea').last()).toHaveValue(/取消這筆預約/);
  // nothing goes on asking; looking for more is the person's to say
  await foot(page).getByRole('button', { name: '回到討論' }).click();
  await expect(page.locator('.dq, .dpi')).toHaveCount(0);
  await expect(foot(page).getByRole('button', { name: '再深入找問題' })).toBeVisible();
});

test('reopening a decision opens the one that depended on it, and a line names it', async ({ page, app }) => {
  await start(page, app);
  await toTheEnd(page);
  await foot(page).getByRole('button', { name: '回到討論' }).click();
  const mail = body(page).locator('.ddec', { hasText: '寄一封確認信' });
  await mail.getByRole('button', { name: '翻案' }).click();
  await turn(page, 'mail');
  await turn(page, 'fail');
  await expect(page.locator('.dnote')).toContainText('確認信寄失敗');
  await expect(stat(page)).toContainText('已決定 2');
});

test('drafts: edit one, delete the rest, add: the comments are there, and ⇧A applies them', async ({ page, app }) => {
  useFake(app, 'two');
  const before = app.md();
  await start(page, app);
  await toTheEnd(page);
  expect(app.md()).toBe(before);
  await page.locator('.ddraft textarea').first().fill('鎖住名額再寫入');
  await page.locator('.ddraft').nth(3).getByRole('button', { name: '刪掉' }).click();
  await page.locator('.ddraft').nth(2).getByRole('button', { name: '刪掉' }).click();
  await expect(page.locator('.ddraft')).toHaveCount(2);
  await expect(page.locator('.ddraft textarea').first()).toHaveValue('鎖住名額再寫入');
  await foot(page).getByRole('button', { name: '加入 2 則評論' }).click();
  await expect(page.locator('.tab.active')).toContainText('評論');
  await expect(page.locator('#sideBody .card')).toHaveCount(2);
  await expect(body(page)).toContainText('鎖住名額再寫入');
  // the deleted ones are still decisions, and the others say they are comments
  await page.keyboard.press('d');
  await expect(body(page).locator('.ddec .pill')).toHaveCount(2);
  await expect(foot(page).getByRole('button', { name: '整理成評論 (2)' })).toBeEnabled();
  await page.keyboard.press('Shift+A');
  // the fake agent changes what the two comments point at
  await expect(page.locator('#tcComments')).toHaveText('0', { timeout: 20_000 });
  expect(app.md()).toContain('(seats checked)');
  expect(app.md()).not.toContain('status=open');
  // the discussion stays in front of the person
  await expect(page.locator('.tab.active')).toHaveText('討論');
});

test('back from the drafts, reopening a decision says once that they are dropped', async ({ page, app }) => {
  await start(page, app);
  await toTheEnd(page);
  await foot(page).getByRole('button', { name: '回到討論' }).click();
  await body(page).locator('.ddec', { hasText: '擋，每堂課' }).getByRole('button', { name: '翻案' }).click();
  await expect(page.locator('.dnote')).toContainText('草稿');
  await pick(page, 'dup', 'multi');
  await foot(page).getByRole('button', { name: '決定，下一題' }).click();
  await expect(body(page)).toContainText('都談完了');
  await expect(page.locator('.dnote')).toHaveCount(0);
  // a decision the design already satisfies is listed with the reason
  await foot(page).getByRole('button', { name: /整理成評論/ }).click();
  await expect(body(page)).toContainText('現在的設計就沒有擋重複');
});

test('decisions that need no change are settled by confirming, also with nothing to add', async ({ page, app }) => {
  await start(page, app);
  await pick(page, 'race', 'tx');
  await pick(page, 'dup', 'multi');
  await pick(page, 'mail', 'screen');
  await foot(page).getByRole('button', { name: '決定，下一題' }).click();
  await expect(body(page)).toContainText('都談完了');
  await foot(page).getByRole('button', { name: '整理成評論 (3)' }).click();
  await page.locator('.ddraft').getByRole('button', { name: '刪掉' }).click();
  await foot(page).getByRole('button', { name: '完成' }).click();
  await expect(page.locator('.tab.active')).toHaveText('討論');
  await expect(body(page).locator('.ddec .pill', { hasText: '不用改' })).toHaveCount(2);
  await foot(page).getByRole('button', { name: '整理成評論 (1)' }).click();
  await expect(page.locator('.ddraft')).toHaveCount(1);
  await foot(page).getByRole('button', { name: '加入 1 則評論' }).click();
  await expect(page.locator('.tab.active')).toContainText('評論');
  await page.keyboard.press('d');
  await expect(foot(page).getByRole('button', { name: '整理成評論', exact: true })).toBeDisabled();
  await body(page).locator('.ddec', { hasText: '不擋' }).getByRole('button', { name: '翻案' }).click();
  await turn(page, 'dup');
  await expect(card(page, 'dup')).toBeVisible();
});

test('a decision that is a comment can be reopened: the comment stays, and a line says so', async ({ page, app }) => {
  await start(page, app);
  await toTheEnd(page);
  await foot(page).getByRole('button', { name: /加入 4 則/ }).click();
  await expect(page.locator('#sideBody .card')).toHaveCount(4);
  await page.keyboard.press('d');
  const row = body(page).locator('.ddec', { hasText: '擋，每堂課' });
  await expect(row).toContainText('已變成評論');
  await row.getByRole('button', { name: '翻案' }).click();
  await turn(page, 'dup');
  await expect(card(page, 'dup')).toBeVisible();
  await expect(page.locator('.dnote')).toContainText('原本的評論還在設計裡');
  await expect(page.locator('#tcComments')).toHaveText('4');
});

test.describe(() => {
  test.use({ discuss: 'thinking' });
  test('a turn that ends while the page is hidden: the new question is there on return, and so is a typed answer', async ({ page, app }) => {
    await start(page, app);
    const hide = (hidden: boolean) =>
      page.evaluate(h => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await card(page, 'race').getByRole('button', { name: '還不確定？先討論這一題' }).click();
    await talkBox(page).locator('[data-disc="quick"]').first().click();
    await expect.poll(async () => (await state(app)).busy).toBe(true);
    await own(page, 'race').fill('用電話擋');
    await hide(true);
    await expect.poll(async () => (await state(app)).busy).toBe(false);
    await expect(talkBox(page).locator('.reply')).toHaveCount(0);
    await hide(false);
    await expect(talkBox(page).locator('.reply')).toBeVisible();
    await expect(own(page, 'race')).toHaveValue('用電話擋');
    expect(app.errors).toEqual([]);
  });
});

test.describe(() => {
  test.use({ discuss: 'slow' });
  test('a typed answer, the focus and the scroll survive updates; the cards work before the turn ends', async ({ page, app }) => {
    await page.setViewportSize({ width: 1440, height: 640 });
    await start(page, app);
    await turn(page, 'dup');
    await own(page, 'dup').fill('打到一半');
    await own(page, 'dup').evaluate((i: HTMLInputElement) => i.setSelectionRange(1, 3));
    await body(page).evaluate(b => (b.scrollTop = 260));
    const top = await body(page).evaluate(b => b.scrollTop);
    const seen = page.waitForResponse(r => r.url().endsWith('/api/doc'));
    app.write(app.md().replace('不必再傳訊息來回確認', '不必來回確認'));
    await seen;
    await expect(page.locator('#sideBody .dsay')).toContainText('設計已經變成');
    await expect(own(page, 'dup')).toHaveValue('打到一半');
    await expect(own(page, 'dup')).toBeFocused();
    expect(await own(page, 'dup').evaluate((i: HTMLInputElement) => [i.selectionStart, i.selectionEnd])).toEqual([1, 3]);
    expect(Math.abs((await body(page).evaluate(b => b.scrollTop)) - top)).toBeLessThan(60);
    expect((await state(app)).busy).toBe(true);
    // On to the next one; the two not answered are kept open when the comments are asked for now.
    await foot(page).getByRole('button', { name: '決定，下一題' }).click();
    await expect(card(page, 'mail')).toBeVisible();
    await foot(page).getByRole('button', { name: '整理成評論 (1)' }).click();
    await expect(stat(page)).toContainText('已決定 1');
    await expect(page.locator('.ddraft')).toHaveCount(1, { timeout: 15_000 });
  });
});

test.describe(() => {
  test.use({ discuss: 'thinking' });
  test('a round that arrives does not move the view from what the person went to look at', async ({ page, app }) => {
    await open(page, app, 'flow');
    await page.keyboard.press('d');
    await page.getByRole('button', { name: '談整份設計' }).click();
    await expect(body(page)).toContainText('agent 在想');
    await page.keyboard.press('5');
    await round(page, 3);
    await page.waitForTimeout(500);
    await expect(page.locator('.vbtn.active')).toHaveAttribute('data-view', 'api');
  });
});

test.describe(() => {
  test.use({ discuss: 'absent' });
  test('absent: what is installed, its size, one button', async ({ page, app }) => {
    await open(page, app);
    await page.keyboard.press('d');
    await expect(body(page)).toContainText('Claude Agent SDK');
    await expect(body(page)).toContainText('79 MB');
    await expect(body(page).getByRole('button')).toHaveCount(1);
    await body(page).getByRole('button', { name: '安裝' }).click();
    await expect(body(page)).toContainText('bun add v1.3');
    await expect(page.getByRole('button', { name: '談整份設計' })).toBeVisible();
  });
});

test.describe(() => {
  test.use({ discuss: 'old' });
  test('an install from before the browser: says why it is offered again', async ({ page, app }) => {
    await open(page, app);
    await page.keyboard.press('d');
    await expect(body(page)).toContainText('chrome-devtools-mcp');
    await expect(body(page)).toContainText('Chrome');
    await body(page).getByRole('button', { name: '安裝' }).click();
    await expect(page.getByRole('button', { name: '談整份設計' })).toBeVisible();
  });
});

test.describe(() => {
  test.use({ discuss: 'noCli' });
  test('no claude: how to install it and log in', async ({ page, app }) => {
    await open(page, app);
    await page.keyboard.press('d');
    await expect(body(page)).toContainText('https://claude.ai/install.sh');
    await expect(body(page)).toContainText('/login');
  });
});

test.describe(() => {
  test.use({ discuss: 'text' });
  test('a turn of text alone: the text, escaped, with Look for more and Turn into comments', async ({ page, app }) => {
    await open(page, app);
    await page.keyboard.press('d');
    await page.getByRole('button', { name: '談整份設計' }).click();
    await expect(page.locator('.dsay')).toContainText('先說明：這份設計 <img src=x onerror=alert(1)> 很小。');
    await expect(foot(page).getByRole('button', { name: '整理成評論' })).toBeDisabled();
    await foot(page).getByRole('button', { name: '再深入找問題' }).click();
    await round(page, 3);
    await expect(page.locator('.dsay')).toHaveCount(0);
  });
});

test.describe(() => {
  test.use({ discuss: 'login' });
  test('a failed turn says what to do, also after a reload, and can be tried again', async ({ page, app }) => {
    await open(page, app);
    await page.keyboard.press('d');
    await page.getByRole('button', { name: '談整份設計' }).click();
    await expect(body(page)).toContainText('沒有登入');
    await page.reload();
    await expect(page.locator('.pane.show .content')).not.toBeEmpty();
    await page.keyboard.press('d');
    await expect(body(page)).toContainText('claude, then /login');
    await body(page).getByRole('button', { name: '再試一次' }).click();
    await round(page, 3);
  });
});

test.describe(() => {
  test.use({ discuss: 'hang' });
  test('a turn can be stopped', async ({ page, app }) => {
    await open(page, app);
    await page.keyboard.press('d');
    await page.getByRole('button', { name: '談整份設計' }).click();
    await foot(page).getByRole('button', { name: '停止' }).click();
    await body(page).getByRole('button', { name: '繼續' }).click();
    await round(page, 3);
  });
});

test('a selected element can be discussed alone', async ({ page, app }) => {
  await open(page, app);
  await page.keyboard.press('d');
  await el(page, M4).locator('text.lbl').click();
  await body(page).getByRole('button', { name: /只談我選的地方/ }).click();
  await expect(body(page)).toContainText('只談 Sequence');
});

test('a question about an element that was deleted says so instead of linking', async ({ page, app }) => {
  await start(page, app);
  app.write(app.md().replace(/ {2}%% @id m4\n.*\n.*\n/, ''));
  await expect(card(page, 'race')).toContainText('設計裡已經沒有了');
  await expect(card(page, 'race').locator('button.dloc')).toHaveCount(0);
  await turn(page, 'dup');
  await expect(card(page, 'dup').locator('button.dloc')).toHaveCount(1);
  await expect(card(page, 'dup')).not.toContainText('設計裡已經沒有了');
});

test.describe(() => {
  test.use({ lang: 'en', locale: 'en-US' });
  test('390 px: nothing scrolls sideways, and all four tabs can be reached', async ({ page, app }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, app);
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const name of ['Chat', 'Comments', 'This round', 'Discuss']) {
      const tab = page.locator('.tab', { hasText: name });
      await tab.click();
      await expect(tab).toHaveClass(/active/);
      const b = (await tab.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(390);
      await fits();
    }
    await page.getByRole('button', { name: 'Discuss the whole design' }).click();
    await round(page, 3);
    await fits();
    for (const q of ['race', 'dup', 'mail']) {
      await card(page, q).locator('.dopt').first().click();
      if (q !== 'mail') await foot(page).getByRole('button', { name: /決定，下一題|Decide, next question/ }).click();
    }
    await foot(page).getByRole('button', { name: 'Decide, next question' }).click();
    await item(page, 'Email fails').getByRole('button', { name: /Change or talk/ }).click();
    await expect(card(page, 'fail')).toBeVisible();
    await fits();
    await foot(page).getByRole('button', { name: /Settle these/ }).click();
    await expect(page.locator('.ddraft')).toHaveCount(4);
    await fits();
    // no Chinese from the page itself
    expect(await page.locator('.side .tabs').innerText()).not.toMatch(/[一-鿿]/);
  });
});

test('what the design leaves open waits in Discuss: no Apply, a ? on its element, and a start asks', async ({ page, app }) => {
  for (const text of ['待確認：滿了回哪個狀態碼？', '待確認：要不要重試？'])
    await fetch(`${app.url}api/comments`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(app.url).origin }, body: JSON.stringify({ target: M4, text }) });
  await open(page, app, 'sequence');
  await expect(page.locator('#tcDiscuss')).toHaveText('2');
  await expect(page.locator('#tcComments')).toHaveText('0');
  await expect(page.locator('#applyCount')).toHaveText('');
  await expect(page.locator('#status')).toContainText('2 個待決定');
  await page.locator('#btnApply').click();
  await expect(page.locator('.tab.active')).toContainText('討論');
  await expect(page.locator('.toast').last()).toContainText('等你決定');
  await expect(page.locator('.sug').first()).toContainText('先回答 2 個待決定的問題');

  await page.locator('.side .tab[data-tab="comments"]').click();
  await expect(body(page)).toContainText('2 個問題等你決定');
  await page.locator('.pane.show .cdot.q').first().click();
  await expect(page.locator('.tab.active')).toContainText('討論');

  // Written by hand, it is a comment like any other.
  await page.locator('.side .tab[data-tab="comments"]').click();
  await page.getByText('看有哪些問題').click();
  await body(page).getByRole('button', { name: '直接寫決定' }).first().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('滿了回 409');
  await page.keyboard.press('Enter');
  await expect(page.locator('#applyCount')).toHaveText('1');
  await expect(page.locator('#tcDiscuss')).toHaveText('1');
  expect(app.md()).toContain('滿了回 409');

  await page.locator('[data-points]').click();
  await round(page, 3);
  expect(app.errors).toEqual([]);
});

test('one question at a time; after the last, the trade-offs are an appendix of the Document and of the handoff', async ({ page, app }) => {
  const before = app.md();
  await start(page, app);
  await expect(page.locator('.dq')).toHaveCount(1);
  await expect(page.locator('.dnav')).toContainText('第 1 題');
  await card(page, 'race').getByRole('button', { name: '還不確定？先討論這一題' }).click();
  const [q, t] = [(await page.locator('.side').boundingBox())!, (await talkBox(page).boundingBox())!];
  expect(t.x).toBeGreaterThanOrEqual(q.x + q.width);
  await talkBox(page).getByRole('button', { name: '你會選哪個，為什麼？' }).click();
  await expect(talkBox(page).locator('.reply')).toBeVisible();
  await pick(page, 'race', 'tx');
  await foot(page).getByRole('button', { name: '決定，下一題' }).click();
  await expect(card(page, 'dup')).toBeVisible();
  await expect(page.locator('.dnav')).toContainText('第 2 題');
  await card(page, 'dup').locator('.dopt[data-o="uniq"]').click();
  await foot(page).getByRole('button', { name: '決定，下一題' }).click();
  await card(page, 'mail').getByRole('button', { name: '先跳過' }).click();
  await expect(stat(page)).toContainText('已決定 2');
  await expect(talkBox(page)).toBeHidden();

  await page.keyboard.press('1');
  const ev = page.locator('#appendix .ev');
  await expect(ev).toHaveCount(2);
  await expect(ev.first()).toContainText('還不是評論');
  await ev.first().locator('summary').click();
  await expect(ev.first().locator('tr.on')).toContainText('✓ 寫入時在同一個交易裡再查一次');
  await expect(ev.first()).toContainText('你會選哪個，為什麼？');
  expect(app.md()).toBe(before);

  const handoff = async () => ((await (await fetch(`${app.url}api/export/handoff`)).json()) as { text: string }).text;
  expect(await handoff()).not.toContain('附錄：決定與取捨');
  await foot(page).getByRole('button', { name: '整理成評論 (2)' }).click();
  await foot(page).getByRole('button', { name: '加入 2 則評論' }).click();
  await expect(ev.first()).not.toContainText('還不是評論');
  expect(await handoff()).toContain('附錄：決定與取捨');
  expect(app.errors).toEqual([]);
});

test('a narrow window has the talk under the options', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, app);
  await card(page, 'race').getByRole('button', { name: '還不確定？先討論這一題' }).click();
  await expect(talkBox(page)).toBeHidden();
  await expect(card(page, 'race').locator('.dask input')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

const sideW = (page: Page) => page.locator('.side').evaluate(e => Math.round(e.getBoundingClientRect().width));

test('Discuss can be widened from its own tab', async ({ page, app }) => {
  await open(page, app, 'flow');
  await page.keyboard.press('d');
  await expect(page.locator('.tab.active')).toHaveText('討論');
  expect(await sideW(page)).toBe(336);
  const wide = page.locator('.side-acts [data-side="wide"]');
  await expect(wide).toHaveAttribute('aria-pressed', 'false');
  await expect(wide).toHaveAttribute('title', '把面板加寬到約半個視窗');
  await wide.click();
  expect(await sideW(page)).toBe(692);
  await expect(wide).toHaveAttribute('aria-pressed', 'true');
  await expect(wide).toHaveAttribute('title', '回到一般寬度');
  for (const t of ['chat', 'comments', 'changes']) {
    await page.locator(`.tab[data-tab="${t}"]`).click();
    await expect(page.locator('.side-acts [data-side="wide"]')).toBeVisible();
  }
  await page.locator('.side-acts [data-side="wide"]').click();
  expect(await sideW(page)).toBe(336);
  await expect(page.locator('[data-chat="wide"]')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('the whole window shows only the header and the panel, and Esc comes back', async ({ page, app }) => {
  await open(page, app, 'flow');
  await page.keyboard.press('d');
  const full = page.locator('.side-acts [data-side="whole"]');
  await expect(full).toHaveAttribute('title', '整個視窗（再按一次回來）');
  await full.click();
  await expect(page.locator('#app')).toHaveClass(/sidemax/);
  await expect(page.locator('.top')).toBeVisible();
  await expect(page.locator('.stage')).toBeHidden();
  await expect(page.locator('.rail')).toBeHidden();
  expect(await sideW(page)).toBeGreaterThan(1300);
  await expect(full).toHaveAttribute('title', '回到原本的版面');
  await expect(full).toHaveAttribute('aria-pressed', 'true');
  // a menu open: Esc closes it first
  await page.locator('.tab[data-tab="chat"]').click();
  await page.locator('[data-chat="model"]').click();
  await expect(page.locator('[data-chat="model"]')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-chat="model"]')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#app')).toHaveClass(/sidemax/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).not.toHaveClass(/sidemax/);
  await expect(page.locator('.stage')).toBeVisible();
  await full.click();
  await expect(page.locator('#app')).toHaveClass(/sidemax/);
  await full.click();
  await expect(page.locator('#app')).not.toHaveClass(/sidemax/);
  expect(app.errors).toEqual([]);
});

test('in the whole window the selection is out of sight: Esc leaves first, and the selection is still there', async ({ page, app }) => {
  await open(page, app, 'flow');
  await el(page, 'flow:user-booking#pick').click();
  await expect(el(page, 'flow:user-booking#pick')).toHaveClass(/\bselsrc\b/);
  await page.locator('.side-acts [data-side="whole"]').click();
  await expect(page.locator('#app')).toHaveClass(/sidemax/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).not.toHaveClass(/sidemax/);
  await expect(el(page, 'flow:user-booking#pick')).toHaveClass(/\bselsrc\b/);
  // In sight again, the next Esc clears it.
  await page.keyboard.press('Escape');
  await expect(el(page, 'flow:user-booking#pick')).not.toHaveClass(/\bselsrc\b/);
  expect(app.errors).toEqual([]);
});

test('the buttons do not show on a phone', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, app, 'flow');
  await expect(page.locator('.tab').first()).toBeVisible();
  await expect(page.locator('.side-acts')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('in the whole window Export still opens in view, toasts can show, and Esc closes the dialog before it leaves', async ({ page, app }) => {
  await open(page, app, 'flow');
  await page.locator('.side-acts [data-side="whole"]').click();
  await expect(page.locator('.stage')).toBeHidden();
  const shown = (s: string) => page.locator(s).evaluate(e => getComputedStyle(e).display !== 'none');
  expect(await shown('#toasts')).toBe(true);
  expect(await shown('#modalRoot')).toBe(true);
  await page.locator('#btnExport').click();
  await expect(page.locator('#scrim')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#scrim')).toHaveCount(0);
  await expect(page.locator('#app')).toHaveClass(/sidemax/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).not.toHaveClass(/sidemax/);
  expect(app.errors).toEqual([]);
});

test('where the panel has no room to widen, Widen goes and Whole window stays', async ({ page, app }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await open(page, app, 'flow');
  await expect(page.locator('#app')).toHaveClass(/side-fixed/);
  await expect(page.locator('.side-acts [data-side="wide"]')).toBeHidden();
  await expect(page.locator('.side-acts [data-side="whole"]')).toBeVisible();
});
