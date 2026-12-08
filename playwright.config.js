const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 30000,
  expect: { timeout: 7000 },
  // A stray test.only must not shrink a CI group to one test.
  forbidOnly: !!process.env.CI,
  fullyParallel: false,
  workers: 1,
  // CI gets the annotations and the JSON report the job summary is built from;
  // its log already carries the per-test stream list would repeat. Locally list
  // is what a person reads. Why the summary exists: docs/ANDROID.md, "CI
  // verification".
  reporter: process.env.CI
    ? [
        ['github'],
        ['json', { outputFile: 'test-results/playwright-report.json' }],
        ['html', { open: 'never', outputFolder: 'playwright-report' }]
      ]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: 'http://127.0.0.1:8000',
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    // The welcome sheet is a first-install screen. Seed its "seen" flag so the
    // existing specs meet the app they are written for; welcome.spec.js opts
    // back out and starts with an empty install.
    storageState: {
      cookies: [],
      origins: [
        {
          origin: 'http://127.0.0.1:8000',
          localStorage: [{ name: 'sixfold.welcome.v1', value: '1' }]
        }
      ]
    }
  },
  webServer: {
    command: 'python3 -m http.server 8000 --bind 127.0.0.1',
    url: 'http://127.0.0.1:8000',
    // A runner must test this checkout; only a local run may reuse a server.
    reuseExistingServer: !process.env.CI,
    timeout: 15000
  }
});
