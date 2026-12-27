const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: '.',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://localhost:5174', trace: 'retain-on-failure' },
  webServer: { command: 'npx serve ../comic-boxes/www -l 5174 -L', url: 'http://localhost:5174', reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // The engine behind Safari. It is not a real iPhone, but it catches Safari-only errors.
    { name: 'webkit', use: { ...devices['iPhone 15'] } },
  ],
});
