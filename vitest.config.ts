import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      reporter: ['text', 'lcov', 'cobertura'],
      // Barrel files are never imported by tests directly
      include: ['src/**/*.ts', '!src/index.ts'],
      // Per-file thresholds, enforced by vitest (mirrors zwift-log-parser)
      thresholds: {
        perFile: true,
        lines: 80,
        statements: 80,
        functions: 60,
        branches: 70,
      },
    },
  },
});
