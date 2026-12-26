import { defineConfig } from '@playwright/test'

/** WebKit, because that is the engine the native app shows this page in. One worker: each test owns a real server and real ffmpeg runs. */
export default defineConfig({
  testDir: './tests', testMatch: '**/*.e2e.ts', outputDir: './test-results',
  globalSetup: './tests/global-setup.ts',
  workers: 1, fullyParallel: false, forbidOnly: true, retries: 0, timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { browserName: 'webkit', viewport: { width: 700, height: 480 }, trace: 'retain-on-failure' },
})
