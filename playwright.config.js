import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8099',
    headless: true,
    viewport: { width: 1560, height: 1000 },
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--font-render-hinting=none'] },
  },
  webServer: {
    command: 'python3 -m http.server 8099 --bind 127.0.0.1',
    url: 'http://127.0.0.1:8099/index.html',
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
