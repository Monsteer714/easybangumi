import { describe, expect, it, vi } from 'vitest'
import {
  BangumiClient,
  BangumiError,
  BangumiHttpError,
  BangumiRateLimitError,
} from './bangumi.client'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function createClient(
  fetchImpl: typeof fetch,
  options: Partial<ConstructorParameters<typeof BangumiClient>[0]> = {},
): BangumiClient {
  return new BangumiClient({
    baseUrl: 'https://api.bgm.test',
    fetchImpl,
    sleep: async () => undefined,
    now: () => 0,
    minIntervalMs: 0,
    cacheTtlMs: 60_000,
    rateLimiter: { acquire: async () => undefined, recordCooldown: async () => undefined },
    ...options,
  })
}

describe('BangumiClient OAuth and user methods', () => {
  it('builds an authorize URL with only the OAuth code-flow parameters', () => {
    const client = createClient(vi.fn() as unknown as typeof fetch)
    const url = new URL(
      client.buildAuthorizeUrl({
        clientId: 'client id',
        redirectUri: 'https://easy.example/api/auth/bangumi/callback',
        authorizeUrl: 'https://bgm.test/oauth/authorize',
        state: 'state-value',
      }),
    )

    expect(`${url.origin}${url.pathname}`).toBe('https://bgm.test/oauth/authorize')
    expect([...url.searchParams.entries()]).toEqual([
      ['client_id', 'client id'],
      ['response_type', 'code'],
      ['redirect_uri', 'https://easy.example/api/auth/bangumi/callback'],
      ['state', 'state-value'],
    ])
    expect(() =>
      client.buildAuthorizeUrl({
        clientId: '',
        redirectUri: 'https://easy.example/callback',
        authorizeUrl: 'https://bgm.test/oauth/authorize',
        state: 'state',
      }),
    ).toThrow(BangumiError)
    expect(() =>
      client.buildAuthorizeUrl({
        clientId: 'client',
        redirectUri: 'https://easy.example/callback',
        authorizeUrl: 'https://bgm.test/oauth/authorize?x=1',
        state: 'state',
      }),
    ).toThrow(BangumiError)
  })

  it('exchanges an authorization code on the configured token origin without cache or retries', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({
          access_token: 'access-1',
          refresh_token: 'refresh-1',
          expires_in: 604800.9,
          token_type: 'Bearer',
          extra: 'ignored',
        }),
    )
    const client = createClient(fetchImpl as unknown as typeof fetch)

    const first = await client.exchangeAuthorizationCode({
      code: 'code-1',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://easy.example/api/auth/bangumi/callback',
      tokenUrl: 'https://bgm.test/oauth/access_token',
    })
    await client.exchangeAuthorizationCode({
      code: 'code-2',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://easy.example/api/auth/bangumi/callback',
      tokenUrl: 'https://bgm.test/oauth/access_token',
    })

    expect(first).toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresInSec: 604800,
      tokenType: 'Bearer',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [input, init] = fetchImpl.mock.calls[0] ?? []
    expect(requestUrl(input as Parameters<typeof fetch>[0])).toBe(
      'https://bgm.test/oauth/access_token',
    )
    expect(init?.method).toBe('POST')
    const headers = init?.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(headers.Authorization).toBeUndefined()
    expect(headers['User-Agent']).toContain('EasyBangumi')
    expect(new URLSearchParams(String(init?.body)).toString()).toBe(
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'client-id',
        client_secret: 'client-secret',
        code: 'code-1',
        redirect_uri: 'https://easy.example/api/auth/bangumi/callback',
      }).toString(),
    )
  })

  it('rotates refresh tokens on the configured token endpoint', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({
          access_token: 'access-2',
          refresh_token: 'refresh-2',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
    )
    const client = createClient(fetchImpl as unknown as typeof fetch)

    const token = await client.refreshAccessToken({
      refreshToken: 'refresh-1',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      tokenUrl: 'https://next.bgm.test/oauth/token',
    })

    expect(token).toEqual({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresInSec: 3600,
      tokenType: 'Bearer',
    })
    const [input, init] = fetchImpl.mock.calls[0] ?? []
    expect(requestUrl(input as Parameters<typeof fetch>[0])).toBe(
      'https://next.bgm.test/oauth/token',
    )
    expect(new URLSearchParams(String(init?.body)).toString()).toBe(
      new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: 'client-id',
        client_secret: 'client-secret',
        refresh_token: 'refresh-1',
      }).toString(),
    )
    expect(init?.method).toBe('POST')
  })

  it.each([
    ['not an object', null],
    ['missing access token', {}],
    ['blank access token', { access_token: '  ' }],
    ['bad refresh token', { access_token: 'a', refresh_token: 2 }],
    ['bad expiry', { access_token: 'a', expires_in: 0 }],
    ['bad token type', { access_token: 'a', token_type: ' ' }],
  ])('maps malformed token responses to PARSE: %s', async (_label, body) => {
    const client = createClient(vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch)
    await expect(
      client.refreshAccessToken({
        refreshToken: 'refresh-1',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        tokenUrl: 'https://bgm.test/oauth/access_token',
      }),
    ).rejects.toMatchObject({ code: 'PARSE' })
  })

  it('maps token endpoint HTTP failures without retrying', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        new Response('{"error":"invalid_grant"}', { status: 400 }),
    )
    const client = createClient(fetchImpl as unknown as typeof fetch)

    await expect(
      client.exchangeAuthorizationCode({
        code: 'code',
        clientId: 'client',
        clientSecret: 'secret',
        redirectUri: 'https://easy.example/callback',
        tokenUrl: 'https://bgm.test/oauth/access_token',
      }),
    ).rejects.toBeInstanceOf(BangumiHttpError)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('fetches the current user with bearer auth, no cache, and configurable API origin', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({ id: 42, username: 'alice', nickname: 'Alice', extra: true }),
    )
    const client = createClient(fetchImpl as unknown as typeof fetch, {
      baseUrl: 'https://next-api.bgm.test',
    })

    await expect(client.getCurrentUser('token-a')).resolves.toEqual({
      id: 42,
      username: 'alice',
      nickname: 'Alice',
    })
    await expect(client.getCurrentUser('token-b')).resolves.toEqual({
      id: 42,
      username: 'alice',
      nickname: 'Alice',
    })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [input, init] = fetchImpl.mock.calls[0] ?? []
    expect(requestUrl(input as Parameters<typeof fetch>[0])).toBe('https://next-api.bgm.test/v0/me')
    const headers = init?.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer token-a')
    expect(init?.method).toBe('GET')
  })

  it('rejects malformed current-user payloads and missing tokens', async () => {
    const badPayload = createClient(
      vi.fn(async () => jsonResponse({ id: 0, username: '' })) as unknown as typeof fetch,
    )
    await expect(badPayload.getCurrentUser('token')).rejects.toMatchObject({ code: 'PARSE' })
    await expect(badPayload.getCurrentUser(' ')).rejects.toMatchObject({ code: 'CONFIG' })

    const noNickname = createClient(
      vi.fn(async () => jsonResponse({ id: 7, username: 'bob' })) as unknown as typeof fetch,
    )
    await expect(noNickname.getCurrentUser('token')).resolves.toEqual({
      id: 7,
      username: 'bob',
    })
  })

  it('upserts exact collection status { type } with an empty success response', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        new Response(null, { status: 204 }),
    )
    const client = createClient(fetchImpl as unknown as typeof fetch)

    await expect(
      client.upsertCollection({ subjectId: 123, type: 3, accessToken: 'token' }),
    ).resolves.toBeUndefined()
    const [input, init] = fetchImpl.mock.calls[0] ?? []
    expect(requestUrl(input as Parameters<typeof fetch>[0])).toBe(
      'https://api.bgm.test/v0/users/-/collections/123',
    )
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(JSON.stringify({ type: 3 }))
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer token')
  })

  it('marks exactly one completed episode watched without extra fields', async () => {
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        new Response(null, { status: 202 }),
    )
    const client = createClient(fetchImpl as unknown as typeof fetch)

    await expect(
      client.markEpisodeWatched({ subjectId: 123, episodeId: 456, accessToken: 'token' }),
    ).resolves.toBeUndefined()
    const [input, init] = fetchImpl.mock.calls[0] ?? []
    expect(requestUrl(input as Parameters<typeof fetch>[0])).toBe(
      'https://api.bgm.test/v0/users/-/collections/123/episodes',
    )
    expect(init?.method).toBe('PATCH')
    expect(init?.body).toBe(JSON.stringify({ episode_id: [456], type: 2 }))
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer token')
  })

  it('validates subject, episode, collection, and token inputs before requests', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }))
    const client = createClient(fetchImpl as unknown as typeof fetch)

    await expect(
      client.upsertCollection({ subjectId: 0, type: 3, accessToken: 'token' }),
    ).rejects.toMatchObject({ code: 'INVALID_ID' })
    await expect(
      client.upsertCollection({ subjectId: 1, type: 4 as 1, accessToken: 'token' }),
    ).rejects.toMatchObject({ code: 'CONFIG' })
    await expect(
      client.upsertCollection({ subjectId: 1, type: 3, accessToken: '' }),
    ).rejects.toMatchObject({ code: 'CONFIG' })
    await expect(
      client.markEpisodeWatched({ subjectId: 1, episodeId: -1, accessToken: 'token' }),
    ).rejects.toMatchObject({ code: 'INVALID_ID' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('surfaces rate-limit and network errors without retrying authenticated writes', async () => {
    const rateLimited = createClient(
      vi.fn(
        async () => new Response(null, { status: 429, headers: { 'retry-after': '3' } }),
      ) as unknown as typeof fetch,
    )
    await expect(
      rateLimited.upsertCollection({ subjectId: 1, type: 2, accessToken: 'token' }),
    ).rejects.toBeInstanceOf(BangumiRateLimitError)
    expect(rateLimited).toBeInstanceOf(BangumiClient)

    const fetchImpl = vi.fn(async () => {
      throw new Error('socket closed')
    })
    const networkFailure = createClient(fetchImpl as unknown as typeof fetch)
    await expect(
      networkFailure.markEpisodeWatched({ subjectId: 1, episodeId: 2, accessToken: 'token' }),
    ).rejects.toMatchObject({ code: 'NETWORK' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid token endpoint and redirect URLs as CONFIG errors', async () => {
    const fetchImpl = vi.fn()
    const client = createClient(fetchImpl as unknown as typeof fetch)
    await expect(
      client.refreshAccessToken({
        refreshToken: 'refresh',
        clientId: 'client',
        clientSecret: 'secret',
        tokenUrl: 'http://remote.example/oauth/token',
      }),
    ).rejects.toMatchObject({ code: 'CONFIG' })
    await expect(
      client.exchangeAuthorizationCode({
        code: 'code',
        clientId: 'client',
        clientSecret: 'secret',
        redirectUri: 'not-a-url',
        tokenUrl: 'https://bgm.test/oauth/token',
      }),
    ).rejects.toMatchObject({ code: 'CONFIG' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
