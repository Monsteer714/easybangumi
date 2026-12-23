import { describe, expect, it, vi } from 'vitest'
import type { BangumiRateLimiter } from './bangumi-rate-limiter'
import { BangumiClient, BangumiError, type BangumiRequestSpec } from './bangumi.client'

class RequestTestClient extends BangumiClient {
  requestForTest<T>(spec: BangumiRequestSpec): Promise<T> {
    return this.request<T>(spec)
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('BangumiClient request options', () => {
  it('bypasses the shared cache and sends Authorization for per-call tokens', async () => {
    let calls = 0
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        calls += 1
        const headers = init?.headers as Record<string, string>
        const username = headers.Authorization === 'Bearer token-a' ? 'alice' : 'bob'
        return jsonResponse({ id: calls, username })
      },
    )
    const client = new RequestTestClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 60_000,
    })

    const first = await client.requestForTest<{ id: number; username: string }>({
      method: 'GET',
      path: '/v0/me',
      accessToken: 'token-a',
      cacheKey: 'me',
      retries: 0,
    })
    const second = await client.requestForTest<{ id: number; username: string }>({
      method: 'GET',
      path: '/v0/me',
      accessToken: 'token-b',
      cacheKey: 'me',
      retries: 0,
    })

    expect(first).toEqual({ id: 1, username: 'alice' })
    expect(second).toEqual({ id: 2, username: 'bob' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(client)).not.toContain('token-a')
    expect(JSON.stringify(client)).not.toContain('token-b')
  })

  it('honors retries: 0, records 429 cooldown, and exposes retryAfterMs', async () => {
    const limiter: BangumiRateLimiter = {
      acquire: vi.fn(async () => undefined),
      recordCooldown: vi.fn(async () => undefined),
    }
    const sleep = vi.fn(async () => undefined)
    const fetchImpl = vi.fn(
      async () => new Response(null, { status: 429, headers: { 'retry-after': '2' } }),
    )
    const client = new RequestTestClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
      now: () => 0,
      rateLimiter: limiter,
      cacheTtlMs: 0,
    })

    await expect(
      client.requestForTest({
        method: 'GET',
        path: '/v0/me',
        accessToken: 'token-a',
        retries: 0,
      }),
    ).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      status: 429,
      retryAfterMs: 2_000,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(limiter.acquire).toHaveBeenCalledTimes(1)
    expect(limiter.recordCooldown).toHaveBeenCalledWith(2_000)
  })

  it('caps Retry-After cooldown to the maximum cooldown duration', async () => {
    const limiter: BangumiRateLimiter = {
      acquire: vi.fn(async () => undefined),
      recordCooldown: vi.fn(async () => undefined),
    }
    const fetchImpl = vi.fn(
      async () => new Response(null, { status: 429, headers: { 'retry-after': '999999999' } }),
    )
    const client = new RequestTestClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      rateLimiter: limiter,
      cacheTtlMs: 0,
    })

    await expect(
      client.requestForTest({
        method: 'GET',
        path: '/v0/me',
        accessToken: 'token-a',
        retries: 0,
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 30_000 })
    expect(limiter.recordCooldown).toHaveBeenCalledWith(30_000)
  })

  it.each([202, 204])('supports PATCH form bodies and %i empty responses', async (status) => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        new Response(null, { status }),
    )
    const client = new RequestTestClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      cacheTtlMs: 0,
    })

    await client.requestForTest<void>({
      method: 'PATCH',
      path: '/v0/users/-/collections/123/episodes',
      accessToken: 'token-a',
      body: { form: new URLSearchParams({ a: '1', b: 'two words' }) },
      expect: 'empty',
      retries: 0,
    })

    const call = fetchImpl.mock.calls[0]
    expect(call).toBeDefined()
    const [input, init] = call ?? []
    expect(String(input)).toBe('https://api.bgm.test/v0/users/-/collections/123/episodes')
    const headers = init?.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer token-a')
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(init?.method).toBe('PATCH')
    expect(init?.body).toBe('a=1&b=two+words')
    expect(init?.redirect).toBe('error')
  })

  it('allows a different origin without a token but rejects tokens to another origin', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({ ok: true }),
    )
    const client = new RequestTestClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      cacheTtlMs: 0,
    })

    await client.requestForTest({
      method: 'POST',
      path: '/oauth/access_token',
      baseUrl: 'https://oauth.bgm.test',
      body: { form: new URLSearchParams({ grant_type: 'authorization_code' }) },
      retries: 0,
    })
    const [, init] = fetchImpl.mock.calls[0] ?? []
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined()

    fetchImpl.mockClear()
    await expect(
      client.requestForTest({
        method: 'GET',
        path: '/v0/me',
        baseUrl: 'https://oauth.bgm.test',
        accessToken: 'token-a',
        retries: 0,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects protocol-relative paths before making a request', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({ ok: true }),
    )
    const client = new RequestTestClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimiter: { acquire: async () => undefined, recordCooldown: async () => undefined },
    })

    for (const path of ['//evil.test/v0/me', '/\\evil.test/v0/me']) {
      const error = await client
        .requestForTest({ method: 'GET', path })
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(BangumiError)
      expect(error).toMatchObject({ code: 'CONFIG' })
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
