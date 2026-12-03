import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup/env.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    // Integration suites share one MySQL instance (bookkeeping tables, DDL);
    // running files sequentially avoids deadlocks between their cleanups.
    fileParallelism: false,
  },
});
