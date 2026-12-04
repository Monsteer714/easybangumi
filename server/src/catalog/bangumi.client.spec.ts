import { describe, expect, it, vi } from 'vitest'
import {
  BangumiClient,
  BangumiError,
  BangumiHttpError,
  BangumiNotFoundError,
  BangumiRateLimitError,
} from './bangumi.client'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

describe('BangumiClient', () => {
  it('spaces queued requests by at least the minimum interval', async () => {
    let clock = 0
    const starts: number[] = []
    const sleep = vi.fn(async (ms: number) => {
      clock += ms
    })
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      starts.push(clock)
      const url = new URL(requestUrl(input))
      const id = Number(url.pathname.split('/').pop())
      return jsonResponse({ id, name: `Subject ${id}`, name_cn: `条目 ${id}` })
    })

    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
      now: () => clock,
      minIntervalMs: 1_100,
      cacheTtlMs: 60_000,
    })

    await Promise.all([client.getSubject(1), client.getSubject(2)])

    expect(starts).toHaveLength(2)
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(1_100)
    expect(sleep).toHaveBeenCalledWith(1_100)
  })

  it('caches repeated subject requests', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ id: 1, name: 'Subject' }))
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 1_000,
      minIntervalMs: 0,
    })

    const first = await client.getSubject(1)
    const second = await client.getSubject(1)

    expect(first).toEqual(second)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('retries 5xx responses and then succeeds', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      return calls === 1
        ? jsonResponse({ message: 'busy' }, 500)
        : jsonResponse({ id: 1, name: 'Subject' })
    })
    const sleep = vi.fn(async () => undefined)
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 0,
      retries: 2,
    })

    const subject = await client.getSubject(1)

    expect(subject).toMatchObject({ id: 1, name: 'Subject' })
    expect(calls).toBe(2)
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  it('throws typed errors after retrying transient failures', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ message: 'down' }, 503))
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 0,
      retries: 2,
    })

    await expect(client.getSubject(1)).rejects.toBeInstanceOf(BangumiHttpError)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('does not retry 404 responses', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ message: 'missing' }, 404))
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 0,
    })

    await expect(client.getSubject(42)).rejects.toBeInstanceOf(BangumiNotFoundError)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('surfaces a typed rate limit error when retries are exhausted', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ message: 'slow down' }, 429))
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 0,
      retries: 0,
    })

    await expect(client.getSubject(1)).rejects.toBeInstanceOf(BangumiRateLimitError)
  })

  it('rejects invalid ids without making a request', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ id: 1, name: 'Subject' }))
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      minIntervalMs: 0,
    })

    await expect(client.getSubject(0)).rejects.toBeInstanceOf(BangumiError)
    await expect(client.getSubject(0)).rejects.toMatchObject({ code: 'INVALID_ID' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('posts search keywords to the fixed search path', async () => {
    const fetchImpl = vi.fn(
      async (
        _input: Parameters<typeof fetch>[0],
        _init?: RequestInit,
      ): Promise<Response> =>
        jsonResponse({
          data: [{ id: 2, name: '葬送のフリーレン', name_cn: '葬送的芙莉莲' }],
          total: 1,
        }),
    )
    const client = new BangumiClient({
      baseUrl: 'https://bgm.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 0,
    })

    const results = await client.searchSubjects('葬送的芙莉莲', 5)

    expect(results).toHaveLength(1)
    const call = fetchImpl.mock.calls[0]
    expect(call).toBeDefined()
    const [input, init] = call ?? []
    expect(requestUrl(input as Parameters<typeof fetch>[0])).toBe(
      'https://bgm.test/v0/search/subjects?limit=5',
    )
    expect(JSON.parse(String(init?.body))).toEqual({
      keyword: '葬送的芙莉莲',
      filter: { type: [2] },
    })
  })
})
