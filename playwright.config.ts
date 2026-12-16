import { defineConfig } from '@playwright/test';

// The page suite. Each test starts its own Specfit server (a Bun child process) on a
// temp copy of the fixture, so tests can write design.md freely. The browser is Traditional
// Chinese: with no language chosen the page follows it, and these suites read zh-TW copy.
export default defineConfig({
  testDir: 'tests/ui',
  timeout: 30_000,
  fullyParallel: true,
  workers: 4,
  reporter: 'list',
  use: { browserName: 'chromium', headless: true, locale: 'zh-TW', viewport: { width: 1440, height: 900 } },
});
