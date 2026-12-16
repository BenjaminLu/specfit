import { defineConfig } from '@playwright/test';

// The page suite. Each test starts its own Specfit server (a Bun child process) on a
// temp copy of the fixture, so tests can write design.md freely.
export default defineConfig({
  testDir: 'tests/ui',
  timeout: 30_000,
  fullyParallel: true,
  workers: 4,
  reporter: 'list',
  use: { browserName: 'chromium', headless: true, locale: 'en-US', viewport: { width: 1440, height: 900 } },
});
