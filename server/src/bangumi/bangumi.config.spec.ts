import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { parseEnv } from '../common/env'
import { parseBangumiOAuthConfig } from './bangumi.config'

function validKey(): string {
  return Buffer.alloc(32, 7).toString('base64')
}

function completeEnv(): Record<string, string> {
  return {
    BANGUMI_OAUTH_CLIENT_ID: 'client-id',
    BANGUMI_OAUTH_CLIENT_SECRET: 'client-secret',
    BANGUMI_OAUTH_REDIRECT_URI: 'https://easy.example/api/auth/bangumi/callback',
    BANGUMI_TOKEN_ENCRYPTION_KEY: validKey(),
  }
}

describe('parseBangumiOAuthConfig', () => {
  it('disables the feature when all OAuth settings are absent or blank', () => {
    expect(parseBangumiOAuthConfig({})).toEqual({ enabled: false })
    expect(
      parseBangumiOAuthConfig({
        BANGUMI_OAUTH_CLIENT_ID: '   ',
        BANGUMI_OAUTH_CLIENT_SECRET: '',
        BANGUMI_OAUTH_REDIRECT_URI: '',
        BANGUMI_OAUTH_AUTHORIZE_URL: ' ',
        BANGUMI_OAUTH_TOKEN_URL: '',
        BANGUMI_API_BASE_URL: '',
        BANGUMI_TOKEN_ENCRYPTION_KEY: '',
      }),
    ).toEqual({ enabled: false })
  })

  it('enables with defaults when the required quartet is complete', () => {
    const config = parseBangumiOAuthConfig(completeEnv())
    expect(config).toMatchObject({
      enabled: true,
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://easy.example/api/auth/bangumi/callback',
      authorizeUrl: 'https://bgm.tv/oauth/authorize',
      tokenUrl: 'https://bgm.tv/oauth/access_token',
      apiBaseUrl: 'https://api.bgm.tv',
    })
    if (!config.enabled) throw new Error('expected enabled config')
    expect(config.tokenEncryptionKey).toHaveLength(32)
  })

  it('normalizes configured endpoints and permits localhost HTTP', () => {
    const config = parseBangumiOAuthConfig({
      ...completeEnv(),
      BANGUMI_OAUTH_REDIRECT_URI: 'http://localhost:3000/api/auth/bangumi/callback?source=dev',
      BANGUMI_OAUTH_AUTHORIZE_URL: 'http://127.0.0.1:4000/oauth/authorize/',
      BANGUMI_OAUTH_TOKEN_URL: 'http://localhost:4000/oauth/access_token/',
      BANGUMI_API_BASE_URL: 'https://next.bgm.test/',
    })
    expect(config).toMatchObject({
      enabled: true,
      authorizeUrl: 'http://127.0.0.1:4000/oauth/authorize',
      tokenUrl: 'http://localhost:4000/oauth/access_token',
      apiBaseUrl: 'https://next.bgm.test',
      redirectUri: 'http://localhost:3000/api/auth/bangumi/callback?source=dev',
    })
  })

  it.each([
    'BANGUMI_OAUTH_CLIENT_ID',
    'BANGUMI_OAUTH_CLIENT_SECRET',
    'BANGUMI_OAUTH_REDIRECT_URI',
    'BANGUMI_TOKEN_ENCRYPTION_KEY',
  ])('fails fast when %s is missing from an otherwise configured feature', (missing) => {
    const source = completeEnv()
    delete source[missing]
    expect(() => parseBangumiOAuthConfig(source)).toThrow(
      `Partial Bangumi OAuth configuration: missing ${missing}`,
    )
  })

  it('treats URL-only configuration as partial configuration', () => {
    expect(() => parseBangumiOAuthConfig({ BANGUMI_API_BASE_URL: 'https://api.bgm.test' })).toThrow(
      /Partial Bangumi OAuth configuration/,
    )
  })

  it('rejects malformed encryption keys without echoing their value', () => {
    const badKey = 'not-a-valid-key-but-sensitive'
    for (const key of [
      badKey,
      Buffer.alloc(16, 1).toString('base64'),
      Buffer.alloc(32, 1).toString('base64url'),
      `${Buffer.alloc(32, 1).toString('base64')} `,
    ]) {
      let error: unknown
      try {
        parseBangumiOAuthConfig({ ...completeEnv(), BANGUMI_TOKEN_ENCRYPTION_KEY: key })
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(/BANGUMI_TOKEN_ENCRYPTION_KEY/)
      expect((error as Error).message).not.toContain(key)
    }
  })

  it.each([
    ['BANGUMI_OAUTH_AUTHORIZE_URL', 'http://bgm.example/oauth/authorize'],
    ['BANGUMI_OAUTH_AUTHORIZE_URL', 'https://bgm.example/oauth/authorize?x=1'],
    ['BANGUMI_OAUTH_TOKEN_URL', 'https://bgm.example/oauth/access_token#frag'],
    ['BANGUMI_API_BASE_URL', 'https://user:pass@api.bgm.test'],
    ['BANGUMI_OAUTH_REDIRECT_URI', 'https://easy.example/callback#frag'],
    ['BANGUMI_OAUTH_REDIRECT_URI', 'https://user:pass@easy.example/callback'],
    ['BANGUMI_OAUTH_REDIRECT_URI', 'not-a-url'],
  ])('rejects invalid %s value %s', (name, value) => {
    expect(() => parseBangumiOAuthConfig({ ...completeEnv(), [name]: value })).toThrow()
  })

  it('is enforced fail-fast by parseEnv for API and worker startup', () => {
    expect(() => parseEnv({ BANGUMI_OAUTH_CLIENT_ID: 'client-id' })).toThrow(
      /Partial Bangumi OAuth configuration/,
    )
    expect(() => parseEnv({ ...completeEnv(), BANGUMI_TOKEN_ENCRYPTION_KEY: 'bad-key' })).toThrow(
      /BANGUMI_TOKEN_ENCRYPTION_KEY/,
    )
    expect(parseEnv(completeEnv()).BANGUMI_OAUTH_CLIENT_ID).toBe('client-id')
    expect(parseEnv({}).BANGUMI_OAUTH_CLIENT_ID).toBeUndefined()
  })
})
