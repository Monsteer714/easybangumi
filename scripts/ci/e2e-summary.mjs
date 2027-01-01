import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

function collectSpecs(suites, output) {
  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) output.push(spec)
    collectSpecs(suite.suites, output)
  }
}

export function summarizeResults(results) {
  const specs = []
  collectSpecs(results?.suites, specs)
  let total = 0
  let passed = 0
  let failed = 0
  let skipped = 0
  let retryPassed = 0
  const lines = []

  for (const spec of specs) {
    for (const test of spec.tests ?? []) {
      total += 1
      const attempts = test.results ?? []
      const final = attempts.at(-1)
      const retries = Math.max(0, attempts.length - 1)
      const status = final?.status ?? test.status ?? 'failed'
      const title = `${spec.file ?? ''} › ${spec.title ?? test.title ?? 'unnamed'}`
      if (status === 'passed') {
        passed += 1
        if (retries > 0) retryPassed += 1
        lines.push(`- PASS${retries > 0 ? ` (passed on retry ${retries})` : ''}: ${title}`)
      } else if (status === 'skipped') {
        skipped += 1
        lines.push(`- SKIP: ${title}`)
      } else {
        failed += 1
        lines.push(`- FAIL: ${title}`)
        if (final?.error?.message) {
          const message = String(final.error.message).split('\n')[0].slice(0, 300)
          lines.push(`  - ${message}`)
        }
      }
    }
  }

  return {
    verdict: failed > 0 || total === 0 ? 'FAIL' : 'PASS',
    total,
    passed,
    failed,
    skipped,
    retryPassed,
    durationSec: Math.round((results?.stats?.duration ?? 0) / 1000),
    lines,
  }
}

export function formatSummary(results) {
  const summary = summarizeResults(results)
  return [
    '# E2E / mocked ingestion to playback',
    '',
    `- Result: **${summary.verdict}**`,
    `- Tests: ${summary.total} total, ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped`,
    `- Passed only on retry: ${summary.retryPassed}`,
    `- Duration: ${summary.durationSec}s`,
    '',
    ...summary.lines,
    '',
  ].join('\n')
}

function main() {
  const artifactsDir = path.resolve(process.env.E2E_ARTIFACTS_DIR ?? '.e2e-artifacts')
  const resultsPath = path.join(artifactsDir, 'playwright', 'results.json')
  const summaryDir = path.join(artifactsDir, 'logs')
  const summaryFile = path.join(summaryDir, 'summary.md')
  const summary = existsSync(resultsPath)
    ? formatSummary(JSON.parse(readFileSync(resultsPath, 'utf8')))
    : [
        '# E2E / mocked ingestion to playback',
        '',
        '- Result: **NO RESULTS** (Playwright did not write results.json)',
        '',
      ].join('\n')

  mkdirSync(summaryDir, { recursive: true })
  writeFileSync(summaryFile, summary, 'utf8')
  process.stdout.write(summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary, 'utf8')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
