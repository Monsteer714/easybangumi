import path from 'node:path'
import process from 'node:process'
import { defineConfig } from '@playwright/test'

const port = Number(process.env.E2E_MOCK_PORT ?? 43173)
const baseURL = process.env.E2E_MOCK_BASE_URL ?? `http://127.0.0.1:${port}`
const artifactsDir = path.resolve(process.env.E2E_MOCK_ARTIFACTS_DIR ?? '.e2e-artifacts/mock-smoke')

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(artifactsDir, 'html-report'), open: 'never' }],
  ],
  outputDir: path.join(artifactsDir, 'test-results'),
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
  },
  webServer: {
    command: `npm run preview --workspace=web -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    cwd: path.resolve(process.cwd()),
  },
})
