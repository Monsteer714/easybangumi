import { describe, expect, it } from 'vitest'
import { parseEnv } from '../common/env'

const productionEnv = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production',
  COOKIE_SECURE: 'true',
  ...overrides,
})

describe('production cookie security', () => {
  it('accepts production with COOKIE_SECURE=true', () => {
    const parsed = parseEnv(productionEnv())

    expect(parsed.NODE_ENV).toBe('production')
    expect(parsed.COOKIE_SECURE).toBe(true)
  })

  it('rejects production when COOKIE_SECURE is false', () => {
    expect(() => parseEnv(productionEnv({ COOKIE_SECURE: 'false' }))).toThrow(
      /COOKIE_SECURE must be true/,
    )
  })

  it('rejects production when COOKIE_SECURE is missing', () => {
    const source = productionEnv()
    delete source.COOKIE_SECURE

    expect(() => parseEnv(source)).toThrow(/COOKIE_SECURE must be true/)
  })

  it('keeps the development default unsecured for plain HTTP', () => {
    const parsed = parseEnv({ NODE_ENV: 'development' })

    expect(parsed.COOKIE_SECURE).toBe(false)
  })
})
