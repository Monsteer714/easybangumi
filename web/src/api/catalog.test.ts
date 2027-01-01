import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAnimeUpdates } from './catalog'

const fetchMock = vi.fn<typeof fetch>()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

describe('getAnimeUpdates', () => {
  it('requests /anime/updates with defaults when called without arguments', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }))

    await expect(getAnimeUpdates()).resolves.toEqual({ items: [], nextCursor: null })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/anime/updates')
    expect(init?.signal).toBeUndefined()
    expect(init?.credentials).toBe('include')
  })

  it('forwards cursor, limit, and abort signal', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(jsonResponse({ items: [], nextCursor: 'next' }))
    const controller = new AbortController()

    await expect(
      getAnimeUpdates({ cursor: 'cursor-1', limit: 20 }, { signal: controller.signal }),
    ).resolves.toEqual({ items: [], nextCursor: 'next' })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/anime/updates?cursor=cursor-1&limit=20')
    expect(init?.signal).toBe(controller.signal)
  })
})
