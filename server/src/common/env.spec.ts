import { describe, expect, it } from 'vitest'
import { parseEnv } from './env'

describe('APP_MODE validation', () => {
  it('defaults to production mode', () => {
    expect(parseEnv({}).APP_MODE).toBe('production')
    expect(parseEnv({ NODE_ENV: 'development' }).APP_MODE).toBe('production')
  })

  it('keeps production mode with development defaults and secure production cookies', () => {
    const development = parseEnv({
      APP_MODE: 'production',
      NODE_ENV: 'development',
      COOKIE_SECURE: 'false',
    })
    expect(development.APP_MODE).toBe('production')
    expect(development.COOKIE_SECURE).toBe(false)

    const production = parseEnv({
      APP_MODE: 'production',
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
    })
    expect(production.APP_MODE).toBe('production')
    expect(production.COOKIE_SECURE).toBe(true)
  })

  it('accepts local mode with development or test NODE_ENV and insecure cookies', () => {
    const development = parseEnv({
      APP_MODE: 'local',
      NODE_ENV: 'development',
      COOKIE_SECURE: 'false',
    })
    expect(development.APP_MODE).toBe('local')
    expect(development.COOKIE_SECURE).toBe(false)

    const test = parseEnv({
      APP_MODE: 'local',
      NODE_ENV: 'test',
      COOKIE_SECURE: 'false',
    })
    expect(test.APP_MODE).toBe('local')
  })

  it('treats a missing COOKIE_SECURE as false for local mode', () => {
    const parsed = parseEnv({ APP_MODE: 'local', NODE_ENV: 'development' })
    expect(parsed.APP_MODE).toBe('local')
    expect(parsed.COOKIE_SECURE).toBe(false)
  })

  it('rejects local mode when NODE_ENV=production', () => {
    expect(() =>
      parseEnv({ APP_MODE: 'local', NODE_ENV: 'production', COOKIE_SECURE: 'false' }),
    ).toThrow(/APP_MODE=local requires NODE_ENV/)
  })

  it('rejects local mode when COOKIE_SECURE=true', () => {
    expect(() =>
      parseEnv({ APP_MODE: 'local', NODE_ENV: 'development', COOKIE_SECURE: 'true' }),
    ).toThrow(/COOKIE_SECURE=false/)
  })

  it('rejects unknown APP_MODE values', () => {
    expect(() => parseEnv({ APP_MODE: 'staging', NODE_ENV: 'development' })).toThrow()
  })

  it('keeps the production cookie requirement when APP_MODE=production', () => {
    expect(() =>
      parseEnv({ APP_MODE: 'production', NODE_ENV: 'production', COOKIE_SECURE: 'false' }),
    ).toThrow(/COOKIE_SECURE must be true/)
  })
})
