import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    environmentOptions: {
      jsdom: {
        url: 'http://localhost/',
      },
    },
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/test/**',
        'src/api/schema.d.ts',
        'src/vite-env.d.ts',
      ],
      reporter: ['text', 'json-summary', 'lcov', 'html'],
      reportsDirectory: './coverage',
      thresholds: {
        statements: 30,
        branches: 35,
        functions: 30,
        lines: 35,
        'src/pages/BrowsePage.tsx': { lines: 95, branches: 80 },
        'src/pages/HomePage.tsx': { lines: 90, branches: 60 },
        'src/pages/LoginPage.tsx': { lines: 85, branches: 60 },
        'src/pages/WatchPage.tsx': { lines: 75, branches: 65 },
        'src/pages/AnimePage.tsx': { lines: 65, branches: 50 },
        'src/pages/LibraryPage.tsx': { lines: 75, branches: 65 },
        'src/pages/ManagePage.tsx': { lines: 50, branches: 50 },
      },
    },
  },
})
