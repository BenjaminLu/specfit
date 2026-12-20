// Every page Specfit serves carries a Content-Security-Policy, and nothing the pages do breaks it: the
// five views, Mermaid in the document, the file tree, the export dialog with its preview frame, and the
// home page. Run: bunx playwright test tests/ui/csp.spec.ts
import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, open, test } from './app.ts';

/** Records every CSP violation: the page's own event (each frame's), and Chromium's console line. */
async function watchCsp(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.exposeFunction('__cspViolation', (s: string) => seen.push(s));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e =>
      (window as unknown as { __cspViolation(s: string): void }).__cspViolation(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  page.on('console', m => {
    if (/Content Security Policy/i.test(m.text())) seen.push(m.text());
  });
  return seen;
}

const policy = (csp: string | undefined) => Object.fromEntries((csp ?? '').split(';').map(d => d.trim().split(/\s+/)).filter(d => d[0]).map(d => [d[0]!, d.slice(1)]));

test.describe('design page', () => {
  test.use({ fixture: 'upstream' });

  test('the design page has a CSP, and the views, Mermaid, the tree and the export dialog keep it', async ({ page, app }) => {
    const seen = await watchCsp(page);
    app.write(`${app.md()}\n\`\`\`mermaid\nflowchart LR\n  a["One"] --> b{"Two?"}\n\`\`\`\n`);
    mkdirSync(join(app.dir, 'files', 'notes'), { recursive: true });
    writeFileSync(join(app.dir, 'files', 'notes', 'brand.md'), '# Brand\n\nSay **coffee**.\n');
    const res = await page.goto(`${app.url}#prose`);
    const csp = policy(res!.headers()['content-security-policy']);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'none'"]);
    expect(csp['script-src']!.some(s => s.startsWith("'nonce-"))).toBe(true);
    expect(csp['script-src']).not.toContain("'unsafe-inline'");
    await expect(page.locator('.pane.show .content')).not.toBeEmpty();
    // The document's own Mermaid diagram draws.
    await expect(page.locator('.pane.show .content svg').first()).toBeVisible({ timeout: 20_000 });
    for (const [hash, sel] of [
      ['flow', '[data-view="flow"] .content svg'],
      ['sequence', '[data-view="seq"] .content svg'],
      ['er', '[data-view="er"] .content svg'],
      ['api', '[data-view="api"] .content .api-doc'],
      ['prose', '[data-view="prose"] .content .doc'],
    ] as const) {
      await page.goto(`${app.url}#${hash}`);
      await expect(page.locator(sel).first()).toBeVisible();
    }
    // The file tree, and a file shown from it.
    await page.locator('[data-dir="files/notes"]').click();
    await page.locator('#ftree .fnode').filter({ has: page.locator('.fn', { hasText: /^brand\.md$/ }) }).click();
    await expect(page.locator('.pane.show .content h1')).toHaveText('Brand');
    // The export dialog and its Confluence preview frame.
    await page.locator('#ftree .fnode').filter({ has: page.locator('.fn', { hasText: /^design\.md$/ }) }).click();
    await page.keyboard.press('e');
    await page.locator('[data-exp="confluence"]').click();
    await expect(page.locator('#copyPage')).toBeEnabled({ timeout: 20_000 });
    await expect(page.frameLocator('#cfPage').locator('svg').first()).toBeAttached();
    expect(seen).toEqual([]);
    expect(app.errors).toEqual([]);
  });
});

test.describe('home page', () => {
  test.use({ fixture: 'home', lang: 'en' });

  test('the home page has a CSP and keeps it', async ({ page, app }) => {
    const seen = await watchCsp(page);
    const res = await page.goto(app.url);
    const csp = policy(res!.headers()['content-security-policy']);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['script-src']!.some(s => s.startsWith("'nonce-"))).toBe(true);
    await expect(page.locator('#home')).not.toBeEmpty();
    expect(seen).toEqual([]);
    expect(app.errors).toEqual([]);
  });
});
