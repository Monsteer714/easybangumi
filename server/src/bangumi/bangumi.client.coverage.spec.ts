import { describe, expect, it, vi } from 'vitest'
import type { BangumiRateLimiter } from './bangumi-rate-limiter'
import { BangumiClient, BangumiError } from './bangumi.client'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

const noWaitLimiter: BangumiRateLimiter = {
  acquire: async () => undefined,
  recordCooldown: async () => undefined,
}

function clientWithFetch(
  fetchImpl: typeof fetch,
  options: Partial<ConstructorParameters<typeof BangumiClient>[0]> = {},
): BangumiClient {
  return new BangumiClient({
    baseUrl: 'https://api.bgm.test',
    fetchImpl,
    sleep: async () => undefined,
    now: () => 0,
    cacheTtlMs: 0,
    rateLimiter: noWaitLimiter,
    ...options,
  })
}

describe('BangumiClient coverage paths', () => {
  it('validates base URLs and supports default sleep options', async () => {
    expect(() => new BangumiClient({ baseUrl: 'not a url' })).toThrowError(BangumiError)
    expect(() => new BangumiClient({ baseUrl: 'http://example.com' })).toThrowError(BangumiError)
    expect(() => new BangumiClient({ baseUrl: 'https://u:p@api.bgm.test' })).toThrowError(
      BangumiError,
    )
    expect(new BangumiClient({ baseUrl: 'http://127.0.0.1:3000' })).toBeInstanceOf(BangumiClient)

    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({ id: 1, name: 'Subject' }),
    )
    const client = new BangumiClient({
      baseUrl: 'https://api.bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
      now: () => 0,
    })
    await expect(client.getSubject(1)).resolves.toMatchObject({ id: 1 })
  })

  it('rejects invalid subject, episode, and search payloads and validates keywords', async () => {
    const badSubject = clientWithFetch(async () => jsonResponse({ id: 1, name: '' }))
    await expect(badSubject.getSubject(1)).rejects.toMatchObject({ code: 'PARSE' })

    const badEpisodes = clientWithFetch(async () => jsonResponse({ data: 'not-an-array' }))
    await expect(badEpisodes.getEpisodes(5)).rejects.toMatchObject({ code: 'PARSE' })

    await expect(badSubject.searchSubjects('')).rejects.toThrowError('Bangumi search keyword')
    const badSearch = clientWithFetch(async () => jsonResponse({ data: 'not-an-array' }))
    await expect(badSearch.searchSubjects('term')).rejects.toMatchObject({ code: 'PARSE' })

    const richEpisodes = clientWithFetch(async () =>
      jsonResponse({
        data: [
          {
            id: 1,
            type: 1,
            name: 'n',
            name_cn: 'cn',
            sort: 1,
            ep: 1,
            airdate: '2020-01-01',
            duration: '24:00',
            desc: 'desc',
            comment: 2,
          },
          { id: 2 },
          null,
        ],
        total: 2,
      }),
    )
    const episodes = await richEpisodes.getEpisodes(5)
    expect(episodes).toHaveLength(2)
    expect(episodes.find((episode) => episode.id === 1)).toMatchObject({
      name_cn: 'cn',
      airdate: '2020-01-01',
      comment: 2,
    })

    const richSearch = clientWithFetch(async () =>
      jsonResponse({
        data: [
          {
            id: 2,
            name: 'n',
            name_cn: 'cn',
            date: '2020-01-01',
            eps: 12,
            images: { large: 'x' },
            rating: { score: 8 },
          },
          { id: 3, name: 'minimal' },
          { id: 'bad', name: 'x' },
          null,
        ],
      }),
    )
    const results = await richSearch.searchSubjects('term', 5)
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({ id: 2, name_cn: 'cn' })
  })

  it('clears cache and expires cached entries', async () => {
    let clock = 0
    const fetchImpl = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> =>
        jsonResponse({ id: 1, name: 'Subject' }),
    )
    const client = clientWithFetch(fetchImpl as unknown as typeof fetch, {
      cacheTtlMs: 60_000,
      now: () => clock,
    })

    await client.getSubject(1)
    await client.getSubject(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    client.clearCache()
    await client.getSubject(1)
    expect(fetchImpl).toHaveBeenCalledTimes(2)

    clock = 120_000
    await client.getSubject(1)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('maps timeout, network, and invalid JSON failures', async () => {
    const timedOut = clientWithFetch(async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    })
    await expect(timedOut.getSubject(1)).rejects.toMatchObject({ code: 'TIMEOUT' })

    const networkFailure = clientWithFetch(async () => {
      throw new Error('network down')
    })
    await expect(networkFailure.getSubject(1)).rejects.toMatchObject({ code: 'NETWORK' })

    const invalidJson = clientWithFetch(
      async () =>
        new Response('not json', { status: 200, headers: { 'content-type': 'text/plain' } }),
    )
    await expect(invalidJson.getSubject(1)).rejects.toMatchObject({ code: 'PARSE' })
  })

  it('parses retry-after seconds, dates, zero, and invalid values', async () => {
    const fetchOnce = (header: string) =>
      vi.fn(async () => new Response(null, { status: 429, headers: { 'retry-after': header } }))

    const invalid = clientWithFetch(fetchOnce('not-a-date') as unknown as typeof fetch)
    await expect(invalid.getSubject(1)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterMs: undefined,
    })

    const zero = clientWithFetch(fetchOnce('0') as unknown as typeof fetch)
    await expect(zero.getSubject(1)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterMs: 0,
    })

    const now = Date.parse('2026-01-01T00:00:00Z')
    const cooldown = vi.fn(async () => undefined)
    const dated = clientWithFetch(
      fetchOnce(new Date(now + 5_000).toUTCString()) as unknown as typeof fetch,
      {
        now: () => now,
        rateLimiter: { acquire: async () => undefined, recordCooldown: cooldown },
      },
    )
    await expect(dated.getSubject(1)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterMs: 5_000,
    })
    expect(cooldown).toHaveBeenCalledWith(5_000)
  })

  it('honors retry-after seconds and dates while retrying transient failures', async () => {
    const secondsFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 500, headers: { 'retry-after': '2' } }))
      .mockResolvedValueOnce(jsonResponse({ id: 1, name: 'Subject' }))
    const sleep = vi.fn(async () => undefined)
    const client = clientWithFetch(secondsFetch as unknown as typeof fetch, { retries: 1, sleep })
    await client.getSubject(1)
    expect(sleep).toHaveBeenCalledWith(2_000)

    const now = Date.parse('2026-01-01T00:00:00Z')
    const dateFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 503,
          headers: { 'retry-after': new Date(now + 5_000).toUTCString() },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 1, name: 'Subject' }))
    const dateSleep = vi.fn(async () => undefined)
    const dateClient = clientWithFetch(dateFetch as unknown as typeof fetch, {
      retries: 1,
      sleep: dateSleep,
      now: () => now,
    })
    await dateClient.getSubject(1)
    expect(dateSleep).toHaveBeenCalledWith(5_000)
  })
})
