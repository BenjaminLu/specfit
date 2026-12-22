// The page suite's fixture: each test gets its own Specfit server (serve.ts, a Bun
// child) on a temp copy of the fixture, and a page whose console errors and off-machine
// requests are recorded.
import { test as base, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export interface App {
  url: string;
  dir: string;
  md: () => string;
  write: (md: string) => void;
  errors: string[];
  /** Every request the page made to a host other than 127.0.0.1. */
  external: string[];
}

async function serve(lang?: string, fixture?: 'empty' | 'home' | 'bare' | 'upstream' | 'redis', discuss?: string): Promise<{ child: ChildProcess; url: string; dir: string }> {
  const child = spawn('bun', [join(here, 'serve.ts'), lang ?? '-', fixture ?? '-', ...(discuss ? [discuss] : [])], { stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout! }).once('line', resolve);
    child.once('exit', code => reject(new Error(`serve.ts exited ${code}`)));
  });
  return { child, ...(JSON.parse(line) as { url: string; dir: string }) };
}

export const test = base.extend<{ lang: string | undefined; fixture: 'empty' | 'home' | 'bare' | 'upstream' | 'redis' | undefined; discuss: string | undefined; app: App }>({
  lang: [undefined, { option: true }],
  /**
   * `empty`: a design with only its title, as `specfit <new name>` makes it. `home`: the whole folder, `app.url` the home page. `bare`: a home that does not exist yet.
   * `upstream`: coffee with followed references (serve.ts). `redis`: the English coffee fixture, with a Redis block.
   */
  fixture: [undefined, { option: true }],
  /** The Discuss tab's scripted agent (discuss-agent.ts). */
  discuss: [undefined, { option: true }],
  app: async ({ page, context, lang, fixture, discuss }, use) => {
    const { child, url, dir } = await serve(lang, fixture, discuss);
    const errors: string[] = [];
    page.on('console', m => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', e => errors.push(String(e)));
    const external: string[] = [];
    page.on('request', r => {
      const u = new URL(r.url());
      if (u.protocol !== 'data:' && u.hostname !== '127.0.0.1') external.push(r.url());
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
    const mdPath = join(dir, 'design.md');
    await use({ url, dir, md: () => readFileSync(mdPath, 'utf8'), write: md => writeFileSync(mdPath, md), errors, external });
    child.stdin!.end();
    child.kill('SIGTERM');
  },
});
export { expect };

export async function open(page: Page, app: App, hash = 'sequence', query = '') {
  await page.goto(`${app.url}${query}#${hash}`);
  await expect(page.locator('.pane.show .content')).not.toBeEmpty();
}

/** What the fake Confluence of serve.ts answers now: a version, or why the page cannot be read; `delay` slows each answer. */
export function setPages(app: App, pages: Record<string, number | string>) {
  writeFileSync(join(app.dir, '..', '..', 'pages.json'), JSON.stringify(pages));
}

/** What the fake GitHub of serve.ts answers now: an issue, or why it cannot be read. */
export function setIssues(app: App, issues: Record<string, { title: string; state: string; comments?: number } | string>) {
  writeFileSync(join(app.dir, '..', '..', 'issues.json'), JSON.stringify(issues));
}

export const el = (page: Page, target: string) => page.locator(`.pane.show [data-eid="${target}"]`);
export const doc = async (app: App) => (await (await fetch(`${app.url}api/doc`)).json()) as { version: number; history: { v: number; note: string }[] };

/**
 * Points the shared specfit.json at tests/fake-agent.ts in `mode`, through tests/bin/claude so
 * the page takes it for Claude Code (its models, `--model`); env goes on the command line
 * through env(1).
 */
export function useFake(app: App, mode: string, env: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  const command = ['env', `FAKE_AGENT=${mode}`, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), join(here, '..', 'bin', 'claude'), '--restricted'];
  writeFileSync(join(app.dir, '..', 'specfit.json'), JSON.stringify({ agent: { command, loginHint: 'claude, then /login', ...extra } }));
}
