import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./test/setup.ts'],
    include: ['src/**/*.spec.ts', 'contract/**/*.spec.ts', 'test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'test/integration/**'],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'src/**/*.d.ts'],
      reporter: ['text', 'json-summary', 'lcov', 'html'],
      reportsDirectory: './coverage/unit',
      thresholds: {
        statements: 70,
        branches: 65,
        functions: 70,
        lines: 75,
        'src/acquisitions/identify.service.ts': { lines: 95, branches: 80 },
        'src/acquisitions/release/parser.ts': { lines: 85, branches: 75 },
        'src/playback/playback.service.ts': { lines: 95, branches: 85 },
        'src/library/library.service.ts': { lines: 100, branches: 85 },
        'src/media/subtitles.ts': { lines: 95, branches: 85 },
        'src/media/probe.ts': { lines: 95, branches: 80 },
        'src/worker/pipeline.service.ts': { lines: 85, branches: 75 },
      },
    },
  },
})
