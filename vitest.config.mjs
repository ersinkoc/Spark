import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.mjs'],
    environment: 'node',
    testTimeout: 15000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      exclude: ['scripts/**', 'tests/**', 'examples/**', 'benchmarks/**'],
      reporter: ['text', 'text-summary', 'json-summary'],
      thresholds: {
        lines: 88,
        functions: 84,
        branches: 78,
        statements: 88,
      },
    },
  },
});
