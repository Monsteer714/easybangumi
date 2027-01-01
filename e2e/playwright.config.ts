import { mkdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineConfig } from '@playwright/test'

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:18082'
const artifactsDir = path.resolve(process.env.E2E_ARTIFACTS_DIR ?? '.e2e-artifacts')
const playwrightDir = path.join(artifactsDir, 'playwright')
const browserChannel =
  process.env.E2E_BROWSER_CHANNEL?.trim() || (process.env.CI ? 'chrome' : undefined)

mkdirSync(playwrightDir, { recursive: true })

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  testIgnore: 'mock/**',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(playwrightDir, 'results.json') }],
    ['html', { outputFolder: path.join(playwrightDir, 'html-report'), open: 'never' }],
  ],
  outputDir: path.join(playwrightDir, 'test-results'),
  use: {
    baseURL,
    ...(browserChannel ? { channel: browserChannel } : {}),
    headless: true,
    trace: 'on',
    video: 'on',
    screenshot: 'on',
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
