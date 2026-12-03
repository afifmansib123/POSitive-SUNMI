import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://positive:positive@localhost:5434/positive_test',
      JWT_SECRET: 'test-secret-test-secret-test-secret-test',
      PIN_PEPPER: 'test-pepper-test-pepper-test-pepper-test',
      MQTT_URL: 'mqtt://localhost:1884',
      PAYMENT_PROVIDER: 'test',
      // the oldest app that may sell, for the tests of chapter 41
      MIN_APP_VERSION: '0.1.0',
    },
  },
});
