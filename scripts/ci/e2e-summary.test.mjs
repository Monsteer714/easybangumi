import assert from 'node:assert/strict'
import test from 'node:test'
import { formatSummary, summarizeResults } from './e2e-summary.mjs'

function spec(title, tests) {
  return { title, file: 'e2e/example.spec.ts', tests }
}

test('summarizes passed, retry-passed, failed and skipped results', () => {
  const results = {
    stats: { duration: 12_345 },
    suites: [
      {
        specs: [spec('reads fixture', [{ status: 'expected', results: [{ status: 'passed' }] }])],
        suites: [
          {
            specs: [
              spec('flaky flow', [
                {
                  status: 'expected',
                  results: [
                    { status: 'failed', error: { message: 'first attempt failed' } },
                    { status: 'passed' },
                  ],
                },
              ]),
            ],
          },
        ],
      },
      {
        specs: [
          spec('broken flow', [
            {
              status: 'unexpected',
              results: [{ status: 'failed', error: { message: 'boom\nstack' } }],
            },
          ]),
          spec('statically skipped', [{ status: 'skipped', results: [] }]),
        ],
      },
    ],
  }

  const summary = summarizeResults(results)
  assert.equal(summary.verdict, 'FAIL')
  assert.equal(summary.total, 4)
  assert.equal(summary.passed, 2)
  assert.equal(summary.retryPassed, 1)
  assert.equal(summary.failed, 1)
  assert.equal(summary.skipped, 1)
  assert.equal(summary.durationSec, 12)
  const text = formatSummary(results)
  assert.match(text, /Passed only on retry: 1/)
  assert.match(text, /PASS \(passed on retry 1\)/)
  assert.match(text, /FAIL: e2e\/example\.spec\.ts › broken flow/)
  assert.match(text, /SKIP: e2e\/example\.spec\.ts › statically skipped/)
})

test('empty results are a failing summary rather than a crash', () => {
  const summary = summarizeResults({ suites: [], stats: { duration: 0 } })
  assert.equal(summary.verdict, 'FAIL')
  assert.equal(summary.total, 0)
  assert.match(formatSummary({ suites: [] }), /Result: \*\*FAIL\*\*/)
})
