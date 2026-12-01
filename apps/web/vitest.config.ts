import { defineConfig } from 'vitest/config';

// Unit tests of what has no pixels (src/lib). The files in e2e/ are Playwright's.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
