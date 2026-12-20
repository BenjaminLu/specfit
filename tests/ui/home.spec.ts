// The home page (spec §5.13): every design, New and Import, and the language and theme
// that hold from one design to the next. Run: bunx playwright test tests/ui/home.spec.ts
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, useFake } from './app.ts';

test.use({ fixture: 'home', lang: 'en' });

test('lists every design with its open comments, opens one, and the mark comes back', async ({ page, app }) => {
  await page.goto(app.url);
  const rows = page.locator('.hm-row');
  await expect(rows).toHaveCount(3);
  const tea = page.locator('a.hm-row', { hasText: '紅茶研究' });
  await expect(tea).toContainText('2 open');
  await expect(tea).toContainText('tea · v1');
  const coffee = page.locator('a.hm-row', { hasText: '咖啡手沖課程預約' });
  await expect(coffee).toContainText('No open comments');
  // Newest change first, and one that cannot be read last.
  await expect(rows.first()).toContainText('紅茶研究');
  await expect(rows.last()).toContainText('broken');
  // A folder that cannot be read is listed, with why, and does not hide the rest.
  const broken = page.locator('.hm-row.bad');
  await expect(broken).toContainText('broken');
  await expect(broken).toContainText('Cannot read');
  await expect(broken.locator('a')).toHaveCount(0);
  // The one line about the folder.
  await expect(page.locator('#note')).toContainText(/Your designs are in .+\. Nothing backs this folder up\./);

  await tea.click();
  await expect(page).toHaveURL(/\/d\/tea\/$/);
  await expect(page.locator('.pane.show .content')).not.toBeEmpty();
  await page.locator('a.wordmark').click();
  await expect(page).toHaveURL(app.url);
  await expect(rows).toHaveCount(3);
  expect(app.errors).toEqual([]);
  expect(app.external).toEqual([]);
});

test('a design another Specfit has open says so, with its address, in the page language; the others open', async ({ page, app }) => {
  // This process is the other one: alive for as long as the test runs.
  writeFileSync(join(app.dir, '..', 'tea', '.server.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), url: 'http://127.0.0.1:59999/d/tea/' }));
  await page.goto(app.url);
  await page.locator('a.hm-row', { hasText: '紅茶研究' }).click();
  await expect(page.locator('.busy')).toContainText('"tea" is open in another Specfit');
  await expect(page.locator('.busy')).toContainText(`pid ${process.pid}`);
  await expect(page.locator('.busy main a')).toHaveAttribute('href', 'http://127.0.0.1:59999/d/tea/');
  await page.locator('#lang').selectOption('zh-TW');
  await expect(page.locator('.busy')).toContainText('「tea」已經在另一個 Specfit 開著');
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('a.wordmark').click();
  await page.locator('a.hm-row', { hasText: '咖啡手沖課程預約' }).click();
  await expect(page.locator('.pane.show .content')).not.toBeEmpty();
  // Once the other lets go, the page opens on the next load.
  rmSync(join(app.dir, '..', 'tea', '.server.lock'));
  await page.goto(`${app.url}d/tea/`);
  await expect(page.locator('.pane.show .content')).not.toBeEmpty();
  expect(app.external).toEqual([]);
});

test('Delete asks on the row, then moves the design away; Cancel keeps it; an unreadable one can go too', async ({ page, app }) => {
  await page.goto(app.url);
  const item = (name: string) => page.locator('.hm-item', { hasText: name });
  await expect(page.locator('.hm-row')).toHaveCount(3);
  await item('咖啡手沖課程預約').locator('[data-del]').click();
  const ask = item('咖啡手沖課程預約').locator('.hm-confirm');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText(/moved to .*\.trash/);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  await expect(page.locator('.hm-row')).toHaveCount(3);

  await item('咖啡手沖課程預約').locator('[data-del]').click();
  await item('咖啡手沖課程預約').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.hm-row')).toHaveCount(2);
  await expect(page.locator('#delDone')).toContainText(/Deleted .+: moved to .*\.trash/);
  await item('broken').locator('[data-del]').click();
  await item('broken').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.hm-row')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.hm-row')).toHaveCount(1);
  await expect(page.locator('.hm-row')).toContainText('紅茶研究');
  expect(app.errors).toEqual([]);
});

test('the note can be dismissed and stays dismissed', async ({ page, app }) => {
  await page.goto(app.url);
  await page.locator('#noteX').click();
  await expect(page.locator('#note')).toBeHidden();
  await page.reload();
  await expect(page.locator('.hm-row').first()).toBeVisible();
  await expect(page.locator('#note')).toBeHidden();
});

test('New: a taken name shows the error beside the field; a free one creates the design and opens it', async ({ page, app }) => {
  await page.goto(app.url);
  await page.locator('#btnNew').click();
  await page.locator('#newName').fill('tea');
  await page.locator('#newForm [type=submit]').click();
  await expect(page.locator('#newErr')).toContainText('"tea" is taken: a design or a folder is already called that');
  await expect(page.locator('#newName')).toHaveValue('tea');
  await page.locator('#newName').fill('.bad');
  await page.locator('#newForm [type=submit]').click();
  await expect(page.locator('#newErr')).toContainText('letters, digits');
  await expect(page).toHaveURL(app.url);

  await page.locator('#newName').fill('milk');
  await page.locator('#newForm [type=submit]').click();
  await expect(page).toHaveURL(/\/d\/milk\/$/);
  await expect(page.locator('#docTitle')).toHaveText('milk');
  expect(existsSync(join(app.dir, '..', 'milk', 'design.md'))).toBe(true);
});

test('a plain folder holding the name is said as it is, and a failed list shows the server error, not a blank page', async ({ page, app }) => {
  mkdirSync(join(app.dir, '..', 'plain'));
  await page.goto(app.url);
  await page.locator('#btnNew').click();
  await page.locator('#newName').fill('plain');
  await page.locator('#newForm [type=submit]').click();
  await expect(page.locator('#newErr')).toContainText('is taken: a design or a folder');

  await page.route('**/api/designs', route => (route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { error: 'EACCES: permission denied, scandir' } }) : route.continue()));
  await page.goto(app.url);
  await expect(page.locator('.empty-view')).toContainText('EACCES: permission denied');
});

test('Import: a refused document leaves nothing behind and the same name works next; a good one opens its import', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=design]').click();
  const before = readdirSync(join(app.dir, '..')).sort();
  await page.locator('#impFile').setInputFiles({ name: 'spec.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK') });
  await page.locator('#impForm [type=submit]').click();
  await expect(page.locator('#impErr')).toContainText('Word files');
  expect(readdirSync(join(app.dir, '..')).sort()).toEqual(before);

  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await page.locator('#impForm [type=submit]').click();
  await expect(page).toHaveURL(/\/d\/Booking-rules\/$/);
  await expect(page.locator('.pane.show .content')).toContainText('A class holds 8.');
  await expect(page.locator('#status .agent')).toHaveCount(0, { timeout: 20_000 });
  expect(readdirSync(join(app.dir, '..', 'Booking-rules', 'source'))).toEqual(['spec.md']);
});

test('Import says how to bring a Confluence page in, and refuses an address that is not one, or a file and an address together', async ({ page, app }) => {
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await expect(page.locator('#impForm')).toContainText('Confluence');
  await expect(page.locator('#impForm .hm-tip').first()).toContainText('Chrome');
  const before = readdirSync(join(app.dir, '..')).sort();
  await page.locator('#impUrl').fill('https://example.com/doc');
  await page.locator('#impForm [type=submit]').click();
  await expect(page.locator('#impErr')).toContainText('Confluence Cloud');
  await expect(page.locator('#impWait')).toBeHidden();
  expect(readdirSync(join(app.dir, '..')).sort()).toEqual(before);
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# A\n') });
  await page.locator('#impForm [type=submit]').click();
  await expect(page.locator('#impErr')).toHaveText('A document or an address, not both.');
});

test('Import with a repo path links the design; a path that is not a work tree is refused, in the page language', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  const repo = mkdtempSync(join(tmpdir(), 'specfit-ui-repo-'));
  try {
    spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x']);
    await page.goto(`${app.url}?lang=en`);
    await page.locator('#btnImport').click();
    await page.locator('#impKind [data-kind=design]').click();
    await page.locator('#impRepo').fill('relative/repo');
    await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
    await page.locator('#impForm [type=submit]').click();
    await expect(page.locator('#impErr')).toContainText('starting with "/"');
    await page.locator('#impRepo').fill(join(repo, 'missing'));
    await page.locator('#impForm [type=submit]').click();
    await expect(page.locator('#impErr')).toContainText('is not a git work tree');
    expect(existsSync(join(app.dir, '..', 'Booking-rules'))).toBe(false);
    await page.goto(`${app.url}?lang=zh-TW`);
    await page.locator('#btnImport').click();
    await page.locator('#impKind [data-kind=design]').click();
    await page.locator('#impRepo').fill('relative/repo');
    await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n') });
    await page.locator('#impForm [type=submit]').click();
    await expect(page.locator('#impErr')).toContainText('完整路徑');

    await page.locator('#impRepo').fill(repo);
    await page.locator('#impBranch').fill('ghost');
    await page.locator('#impForm [type=submit]').click();
    await expect(page.locator('#impErr')).toContainText('「ghost」');
    await page.locator('#impBranch').fill('main');
    await page.locator('#impForm [type=submit]').click();
    await expect(page).toHaveURL(/\/d\/Booking-rules\/$/);
    expect(JSON.parse(readFileSync(join(app.dir, '..', 'Booking-rules', '.local.json'), 'utf8'))).toEqual({ links: [{ repo, branch: 'main' }] });
    await expect(page.locator('#btnRefs')).toHaveText('References · 1');
    expect(await page.content()).not.toContain(repo);
    await expect(page.locator('#status .agent')).toHaveCount(0, { timeout: 20_000 });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('Import without a name takes it from the document', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=design]').click();
  await page.locator('#impFile').setInputFiles({ name: 'x.md', mimeType: 'text/markdown', buffer: Buffer.from('# Refund policy\n\ntext\n') });
  await page.locator('#impForm [type=submit]').click();
  await expect(page).toHaveURL(/\/d\/Refund-policy\/$/);
});

test('Import asks what the document is, PRD first; repo rows are added and each sends its repo and branch', async ({ page, app }) => {
  useFake(app, 'crash');
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await expect(page.locator('#impKind [data-kind]')).toHaveText([/^PRD/, /^Design spec/]);
  await expect(page.locator('#impKind .on')).toHaveAttribute('data-kind', 'prd');
  await page.locator('#impMore').click();
  await expect(page.locator('#impRepos .hm-repo')).toHaveCount(2);
  await page.locator('#impRepos .hm-repo').nth(0).locator('[data-repo]').fill('/nowhere/a');
  await page.locator('#impRepos .hm-repo').nth(1).locator('[data-repo]').fill('/nowhere/b');
  await page.locator('#impRepos .hm-repo').nth(1).locator('[data-branch]').fill('feat-x');
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Group booking\n') });
  // The form's fields as the page sends them (a body with a file is not visible to the test as text).
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    const record = (input: RequestInfo | URL, init?: RequestInit) => {
      const b = init?.body;
      if (b instanceof FormData) (window as unknown as { sent: [string, string][] }).sent = [...b.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `file:${(v as File).name}`]);
      return real(input, init);
    };
    window.fetch = record as typeof fetch;
  });
  await page.locator('#impForm [type=submit]').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { sent?: [string, string][] }).sent)).toEqual([
    ['file', 'file:spec.md'],
    ['kind', 'prd'],
    ['repo', '/nowhere/a'],
    ['branch', ''],
    ['repo', '/nowhere/b'],
    ['branch', 'feat-x'],
  ]);
  await expect(page.locator('#impErr')).toContainText('/nowhere/a');
});

test('A PRD import opens the design with only its title, and no agent runs', async ({ page, app }) => {
  useFake(app, 'crash');
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Group booking\n\nGroups of up to six.\n') });
  await page.locator('#impForm [type=submit]').click();
  await expect(page).toHaveURL(/\/d\/Group-booking\/$/);
  expect(readFileSync(join(app.dir, '..', 'Group-booking', 'design.md'), 'utf8').trim()).toMatch(/^# Group booking/);
  expect(existsSync(join(app.dir, '..', 'Group-booking', 'prd.json'))).toBe(true);
});

/** Drops files named by their relative paths (and `big` ones over 20 MB) on the Import form's related-files area. */
async function dropRelated(page: import('@playwright/test').Page, paths: string[], big: string[] = []) {
  await page.evaluate(
    ({ paths, big }) => {
      const dt = new DataTransfer();
      for (const p of paths) dt.items.add(new File(['hello ' + p], p, { type: 'text/plain' }));
      for (const p of big) dt.items.add(new File([new Uint8Array(21 * 1024 * 1024)], p));
      const el = document.querySelector('#impFilesDrop')!;
      el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    { paths, big },
  );
}

/** What the page asks the server while importing, in order; the import is marked `hold` when the server answered that it held. */
function watch(page: import('@playwright/test').Page) {
  const seen: string[] = [];
  page.on('request', r => {
    const u = new URL(r.url());
    if (r.method() === 'POST' && /\/api\/(designs\/import|files|import\/go)$/.test(u.pathname)) seen.push(u.pathname.replace(/^\/d\/[^/]+/, ''));
  });
  page.on('response', async r => {
    if (r.request().method() === 'POST' && r.url().endsWith('/api/designs/import') && ((await r.json().catch(() => ({}))) as { held?: boolean }).held) seen[seen.indexOf('/api/designs/import')] += ' hold';
  });
  return seen;
}

test('Import has a Related files part under the repos, its explanation is a tooltip, and the document drop area stays', async ({ page, app }) => {
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  const form = page.locator('#impForm');
  await expect(form.locator('.hm-label', { hasText: 'Related files (optional)' })).toBeVisible();
  const area = page.locator('#impFilesDrop');
  await expect(area).toBeVisible();
  await expect(area).toHaveAttribute('title', /20 MB/);
  await expect(page.locator('#impDrop')).toContainText('Or drop a file here (.md / .html)');
  // It sits after the repos.
  const y = async (sel: string) => (await page.locator(sel).boundingBox())!.y;
  expect(await y('#impFilesDrop')).toBeGreaterThan(await y('#impMore'));
  // A drop on the document's area is still the document, not a related file.
  await page.locator('#impDrop').evaluate(el => {
    const dt = new DataTransfer();
    dt.items.add(new File(['# A\n'], 'a.md'));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#impDrop')).toContainText('a.md');
  await expect(page.locator('#impFilesList li')).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test('dropped files are listed with their size and a remove button; refused ones stay struck through with the reason', async ({ page, app }) => {
  await page.goto(`${app.url}?lang=zh-TW`);
  await page.locator('#btnImport').click();
  await expect(page.locator('#impForm .hm-label', { hasText: '相關檔案（選填）' })).toBeVisible();
  await dropRelated(page, ['brand/brand-copy.md', 'notes.md', '.env'], ['recording.mov']);
  const rows = page.locator('#impFilesList li');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('brand/brand-copy.md');
  await expect(rows.nth(0).locator('.fs')).toHaveText(/\d+ B|\d+(\.\d)? KB/);
  await expect(rows.nth(0).locator('.fx')).toHaveCount(1);
  await expect(rows.nth(1)).toContainText('notes.md');
  await expect(rows.nth(2)).toHaveClass(/\bno\b/);
  await expect(rows.nth(2)).toContainText('.env');
  await expect(rows.nth(2)).toContainText('檔名看起來像資料或機密');
  await expect(rows.nth(2).locator('.fx')).toHaveCount(0);
  await expect(rows.nth(3)).toHaveClass(/\bno\b/);
  await expect(rows.nth(3)).toContainText('recording.mov');
  await expect(rows.nth(3)).toContainText('大於 20 MB');
  expect(await rows.nth(3).locator('.fp').evaluate(el => getComputedStyle(el).textDecorationLine)).toBe('line-through');
  await expect(page.locator('#impFilesSum')).toContainText('2 個檔案');
  // ✕ takes a row out.
  await rows.nth(1).locator('.fx').click();
  await expect(rows).toHaveCount(3);
  await expect(page.locator('#impFilesSum')).toContainText('1 個檔案');
  expect(app.errors).toEqual([]);
});

test('Import a Design spec with files: the import holds, each file goes in, then go; the design opens with them in its tree', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  const seen = watch(page);
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=design]').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await dropRelated(page, ['brand/brand-copy.md', 'notes.md', '.env']);
  await page.locator('#impForm [type=submit]').click();
  await expect(page).toHaveURL(/\/d\/Booking-rules\/$/);
  expect(seen).toEqual(['/api/designs/import hold', '/api/files', '/api/files', '/api/import/go']);
  await expect(page.locator('#status .agent')).toHaveCount(0, { timeout: 20_000 });
  const files = join(app.dir, '..', 'Booking-rules', 'files');
  expect(readFileSync(join(files, 'brand/brand-copy.md'), 'utf8')).toBe('hello brand/brand-copy.md');
  expect(readFileSync(join(files, 'notes.md'), 'utf8')).toBe('hello notes.md');
  expect(existsSync(join(files, '.env'))).toBe(false);
  await page.goto(`${app.url}d/Booking-rules/#prose`);
  await expect(page.locator('#ftree')).toContainText('notes.md');
  await page.locator('#ftree [data-dir="files/brand"]').click();
  await expect(page.locator('#ftree')).toContainText('brand-copy.md');
  expect(app.errors).toEqual([]);
});

test('Import a PRD with files: no hold and no go; the files are uploaded and the design opens with them', async ({ page, app }) => {
  useFake(app, 'crash');
  const seen = watch(page);
  await page.goto(app.url);
  await page.locator('#btnImport').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Group booking\n\nGroups of up to six.\n') });
  await dropRelated(page, ['brand/brand-copy.md', 'notes.md']);
  await page.locator('#impForm [type=submit]').click();
  await expect(page).toHaveURL(/\/d\/Group-booking\/$/);
  expect(seen).toEqual(['/api/designs/import', '/api/files', '/api/files']);
  const files = join(app.dir, '..', 'Group-booking', 'files');
  expect(readdirSync(files).sort()).toEqual(['brand', 'notes.md']);
  await page.goto(`${app.url}d/Group-booking/#prose`);
  await expect(page.locator('#ftree')).toContainText('notes.md');
  expect(app.errors).toEqual([]);
});

test('a file that fails to upload is listed in the form, the others go in, go still runs, and Open the design leaves', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  const seen = watch(page);
  let failed = false;
  await page.route('**/api/files', async route => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'disk on fire' }) });
    } else await route.continue();
  });
  await page.goto(`${app.url}?lang=en`);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=design]').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await dropRelated(page, ['first.md', 'second.md']);
  await page.locator('#impForm [type=submit]').click();
  const rows = page.locator('#impFilesList li');
  await expect(rows.first()).toHaveClass(/\bno\b/);
  await expect(rows.first()).toContainText('first.md');
  await expect(rows.first()).toContainText('disk on fire');
  await expect(rows.nth(1)).not.toHaveClass(/\bno\b/);
  const go = page.locator('#impForm [type=submit]');
  await expect(go).toHaveText('Open the design');
  await expect(go).toBeEnabled();
  await expect(page).toHaveURL(`${app.url}?lang=en`);
  expect(seen).toEqual(['/api/designs/import hold', '/api/files', '/api/files', '/api/import/go']);
  expect(readdirSync(join(app.dir, '..', 'Booking-rules', 'files'))).toEqual(['second.md']);
  await go.click();
  await expect(page).toHaveURL(/\/d\/Booking-rules\/$/);
});

test('while files upload the form is locked: a drop adds nothing and the remove buttons are disabled, also after a failure', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  let first = true;
  await page.route('**/api/files', async route => {
    await new Promise(r => setTimeout(r, 1200));
    if (first) {
      first = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'disk on fire' }) });
    } else await route.continue();
  });
  await page.goto(`${app.url}?lang=en`);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=design]').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await dropRelated(page, ['first.md', 'second.md']);
  await page.locator('#impForm [type=submit]').click();
  await expect(page.locator('#impFilesDrop')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#impDrop')).toHaveAttribute('aria-disabled', 'true');
  await dropRelated(page, ['late.md']);
  await expect(page.locator('#impFilesList li')).toHaveCount(2);
  await expect(page.locator('#impFilesList .fx').first()).toBeDisabled();
  await expect(page.locator('#impForm [type=submit]')).toHaveText('Open the design', { timeout: 10_000 });
  await expect(page.locator('#impFilesList .fx')).toBeDisabled();
  await dropRelated(page, ['later.md']);
  await expect(page.locator('#impFilesList li')).toHaveCount(2);
});

test('a file whose upload never reaches the server says the connection failed, in the page language', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  await page.route('**/api/files', route => route.abort('connectionfailed'));
  await page.goto(`${app.url}?lang=zh-TW`);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=prd]').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await dropRelated(page, ['first.md']);
  await page.locator('#impForm [type=submit]').click();
  const row = page.locator('#impFilesList li').first();
  await expect(row).toHaveClass(/\bno\b/);
  await expect(row.locator('.fs')).toHaveText('傳不出去：連線失敗');
});

test('while related files are sent the status line counts them', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  await page.route('**/api/files', async route => {
    await new Promise(r => setTimeout(r, 700));
    await route.continue();
  });
  await page.goto(`${app.url}?lang=en`);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=prd]').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await dropRelated(page, ['a.md', 'b.md', 'c.md']);
  await page.locator('#impForm [type=submit]').click();
  const wait = page.locator('#impWait');
  await expect(wait).toHaveText('Sending files… 1 / 3');
  await expect(wait).toHaveText('Sending files… 2 / 3');
  await expect(page).toHaveURL(/\/d\/Booking-rules\/$/, { timeout: 15_000 });
});

test('a folder dropped as entries is walked: nested folders keep their paths, a dot-file inside stays behind', async ({ page, app }) => {
  await page.goto(`${app.url}?lang=en`);
  await page.locator('#btnImport').click();
  await page.evaluate(() => {
    // FileSystemEntry objects as a browser gives them for a dropped folder.
    const file = (name: string, full: string) => ({ name, fullPath: full, isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(new File(['x'], name)) });
    const dir = (name: string, full: string, kids: object[]) => ({
      name,
      fullPath: full,
      isFile: false,
      isDirectory: true,
      createReader: () => {
        let given = false;
        return { readEntries: (ok: (b: object[]) => void) => ok(given ? [] : ((given = true), kids)) };
      },
    });
    const root = dir('docs', '/docs', [file('.DS_Store', '/docs/.DS_Store'), file('a.md', '/docs/a.md'), dir('deep', '/docs/deep', [file('b.md', '/docs/deep/b.md')])]);
    const dt = { items: [{ kind: 'file', webkitGetAsEntry: () => root }], files: [], types: ['Files'] };
    const el = document.querySelector<HTMLElement>('#impFilesDrop')!;
    el.ondrop!({ preventDefault() {}, dataTransfer: dt } as unknown as DragEvent);
  });
  await expect(page.locator('#impFilesList li .fp')).toHaveText(['docs/a.md', 'docs/deep/b.md']);
});

test('an import the server refuses sends no file and leaves the form as it was', async ({ page, app }) => {
  useFake(app, 'import', { FAKE_STEP: '300' });
  const seen = watch(page);
  await page.route('**/api/designs/import', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'taken' }) }));
  await page.goto(`${app.url}?lang=en`);
  await page.locator('#btnImport').click();
  await page.locator('#impKind [data-kind=design]').click();
  await page.locator('#impFile').setInputFiles({ name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('# Booking rules\n\nA class holds 8.\n') });
  await dropRelated(page, ['first.md', 'second.md']);
  await page.locator('#impForm [type=submit]').click();
  await expect(page.locator('#impErr')).not.toBeEmpty();
  expect(seen).toEqual(['/api/designs/import']);
  await expect(page.locator('#impFilesList li')).toHaveCount(2);
  await expect(page.locator('#impFilesList .fx').first()).toBeEnabled();
  const go = page.locator('#impForm [type=submit]');
  await expect(go).toHaveText('Import');
  await expect(go).toBeEnabled();
  await expect(page.locator('#impFilesDrop')).not.toHaveAttribute('aria-disabled', 'true');
});

test.describe('language and theme', () => {
  test('the language chosen in a design holds on the home page, and back', async ({ page, app }) => {
    await page.goto(`${app.url}d/coffee/`);
    await expect(page.locator('#btnExport')).toContainText('Export');
    await page.locator('#lang').selectOption('zh-TW');
    await expect(page.locator('#btnExport')).toContainText('匯出');
    await page.locator('a.wordmark').click();
    await expect(page).toHaveURL(app.url);
    await expect(page.locator('.hm-head h1')).toHaveText('設計');
    await expect(page.locator('#note')).toContainText('設計都放在');
    await page.locator('#lang').selectOption('zh-CN');
    await expect(page.locator('#note')).toContainText('设计都放在');
    await page.goto(`${app.url}d/tea/`);
    await expect(page.locator('#btnExport')).toContainText('汇出');
    // The choice is the browser's: no file was written for it.
    expect(readFileSync(join(app.dir, '..', 'specfit.json'), 'utf8')).toBe('{"lang":"en"}');
  });

  test('?lang= comes before the saved choice, and the saved choice before specfit.json', async ({ page, app }) => {
    await page.goto(app.url);
    await expect(page.locator('.hm-head h1')).toHaveText('Designs');
    await page.goto(`${app.url}?lang=zh-TW`);
    await expect(page.locator('.hm-head h1')).toHaveText('設計');
    await page.evaluate(() => localStorage.setItem('sf-lang', 'zh-CN'));
    await page.goto(app.url);
    await expect(page.locator('.hm-head h1')).toHaveText('设计');
    await page.goto(`${app.url}?lang=en`);
    await expect(page.locator('.hm-head h1')).toHaveText('Designs');
  });

  test('the theme chosen on one page holds on the other', async ({ page, app }) => {
    await page.goto(app.url);
    await page.locator('#btnTheme').click();
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(['light', 'dark']).toContain(theme);
    await page.goto(`${app.url}d/coffee/`);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
  });
});

test('no horizontal scroll at 390 px, in light or dark, with the forms open', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(app.url);
    await page.locator('#btnImport').click();
    await expect(page.locator('#impForm')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.goto(`${app.url}d/coffee/`);
    await expect(page.locator('.pane.show .content')).not.toBeEmpty();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
});

test.describe('a home that does not exist yet', () => {
  test.use({ fixture: 'bare' });

  test('opens empty with New and Import, and nothing is made until a design is', async ({ page, app }) => {
    await page.goto(`${app.url}?lang=en`);
    await expect(page.locator('.hm-empty')).toContainText('No designs yet');
    await expect(page.locator('#btnImport')).toBeVisible();
    expect(existsSync(join(app.dir, '..'))).toBe(false);
    await page.locator('#btnNew').click();
    await page.locator('#newName').fill('first');
    await page.locator('#newForm [type=submit]').click();
    await expect(page).toHaveURL(/\/d\/first\/$/);
    expect(existsSync(join(app.dir, '..', 'first', 'design.md'))).toBe(true);
  });
});
