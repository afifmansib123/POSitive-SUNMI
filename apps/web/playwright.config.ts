import { defineConfig } from '@playwright/test';

// The back office checked in a real browser (Google Chrome, as installed on the machine), against
// a backend and a build of the app that this file starts for the purpose:
//   backend  port 3100, on the e2e database `positive_test`, emptied first (as the backend's own e2e tests do)
//   web      port 3101, built and started as in production, pointed at that backend
// Nothing touches the development database or the servers a developer has running on 3000 and 3001.
// Do not run it while the backend's e2e tests run: both use `positive_test`.
const BACKEND = 'http://localhost:3100';
const env = {
  NODE_ENV: 'test', PORT: '3100', DATABASE_URL: 'postgres://positive:positive@localhost:5434/positive_test',
  JWT_SECRET: 'test-secret-test-secret-test-secret-test', PIN_PEPPER: 'test-pepper-test-pepper-test-pepper-test',
  MQTT_URL: 'mqtt://localhost:1883', PAYMENT_PROVIDER: 'test',
  MIN_APP_VERSION: '0.1.0', // the oldest app that may sell, for the devices page (chapter 41)
  PICTURE_STORE: 'disk', PICTURE_DIR: '.pictures-test', // pictures on this machine, never in a bucket (chapter 29)
};

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1, // one shop's catalogue is changed by one person at a time, as in a shop
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3101', channel: 'chrome', viewport: { width: 1280, height: 900 }, testIdAttribute: 'data-testid', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      // Make and empty the database, then the backend itself.
      command: 'pnpm -w build:packages && pnpm exec tsx -e "import(\'./test/global-setup.ts\').then((m) => m.default())" && pnpm exec nest start',
      cwd: '../backend', env, url: `${BACKEND}/v1/health`, reuseExistingServer: false, timeout: 180_000, stdout: 'ignore', stderr: 'pipe',
    },
    {
      command: 'pnpm exec next build && pnpm exec next start -p 3101',
      env: { BACKEND_URL: BACKEND }, url: 'http://localhost:3101/sign-in', reuseExistingServer: false, timeout: 240_000, stdout: 'ignore', stderr: 'pipe',
    },
  ],
});
