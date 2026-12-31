import { afterEach, describe, expect, it, vi } from 'vitest'
import { BangumiClient } from '../bangumi/bangumi.client'
import { parseBangumiOAuthConfig } from '../bangumi/bangumi.config'
import { RedisBangumiRateLimiter, type BangumiRateLimiter } from '../bangumi/bangumi-rate-limiter'
import { createBangumiOAuthConfig } from '../bangumi/bangumi.module'
import { createBangumiClient, createBangumiRateLimiter } from './catalog.module'

const noWaitLimiter: BangumiRateLimiter = {
  acquire: async () => undefined,
  recordCooldown: async () => undefined,
}

describe('CatalogModule factories', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates one shared limiter and a client using it', () => {
    const limiter = createBangumiRateLimiter()
    expect(limiter).toBeInstanceOf(RedisBangumiRateLimiter)

    const client = createBangumiClient(limiter)
    expect(client).toBeInstanceOf(BangumiClient)
    expect(typeof createBangumiOAuthConfig().enabled).toBe('boolean')
  })

  it('uses the configured API base URL when Bangumi OAuth is enabled', async () => {
    const fetchMock = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
        new Response(JSON.stringify({ id: 1, name: 'Subject' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const config = parseBangumiOAuthConfig({
      BANGUMI_OAUTH_CLIENT_ID: 'client',
      BANGUMI_OAUTH_CLIENT_SECRET: 'secret',
      BANGUMI_OAUTH_REDIRECT_URI: 'https://easy.example/callback',
      BANGUMI_API_BASE_URL: 'https://next-api.bgm.test',
      BANGUMI_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    })
    const client = createBangumiClient(noWaitLimiter, config)

    await client.getSubject(1)

    const [input] = fetchMock.mock.calls[0] ?? []
    expect(String(input)).toBe('https://next-api.bgm.test/v0/subjects/1')
  })
})
