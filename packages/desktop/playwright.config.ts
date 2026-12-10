import { defineConfig } from '@playwright/test';
import { scaleE2ETimeout } from './tests/e2e/helpers/e2e-timeout';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  workers: process.env.CI ? 1 : 4,
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : [['html', { open: 'never' }]],
  actionTimeout: scaleE2ETimeout(30000),
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure'
  },

  projects: [
    {
      name: 'electron',
      testMatch: /.*\.spec\.ts/
    }
  ],

  // Timeout settings for Electron (slower to start than browser, especially on macOS CI)
  timeout: scaleE2ETimeout(180000),
  expect: {
    timeout: scaleE2ETimeout(30000)
  }
});
