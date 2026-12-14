import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiFetch } from './client'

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

describe('apiFetch', () => {
  it('builds a same-origin URL and skips empty query values', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(jsonResponse({ items: [] }))

    await apiFetch('/anime', {
      query: { q: 'frieren', page: 1, empty: undefined, nil: null, first: false },
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/anime?q=frieren&page=1&first=false')
  })

  it('sends JSON with content type, credentials, and the caller signal', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(jsonResponse({ id: 'anime-1' }))
    const controller = new AbortController()

    await apiFetch('/library/anime-1', {
      method: 'PUT',
      json: { status: 'WATCHING' },
      signal: controller.signal,
    })

    const [, init] = fetchMock.mock.calls[0]
    const headers = init?.headers as Headers
    expect(init?.method).toBe('PUT')
    expect(init?.credentials).toBe('include')
    expect(init?.body).toBe('{"status":"WATCHING"}')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('accept')).toBe('application/json')
    expect(init?.signal).toBe(controller.signal)
  })

  it('returns undefined for 204 responses', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

    await expect(apiFetch('/admin/tasks/1')).resolves.toBeUndefined()
  })

  it('parses JSON response bodies', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(jsonResponse({ status: 'ok', count: 2 }))

    await expect(apiFetch('/health')).resolves.toEqual({ status: 'ok', count: 2 })
  })

  it('uses a string error message from the response body', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(
      new Response('nope', { status: 403, headers: { 'content-type': 'text/plain' } }),
    )

    await expect(apiFetch('/admin/tasks')).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      message: 'nope',
    })
  })

  it('joins array validation messages into one ApiError', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({ message: ['密码需为 8–128 位', '用户名无效'] }, 400),
    )

    const error = (await apiFetch('/auth/login').catch((reason) => reason)) as ApiError

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(400)
    expect(error.message).toBe('密码需为 8–128 位; 用户名无效')
    expect(error.details).toEqual({ message: ['密码需为 8–128 位', '用户名无效'] })
  })

  it('rejects a successful non-JSON response instead of casting it', async () => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(
      new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } }),
    )

    await expect(apiFetch('/health')).rejects.toMatchObject({
      name: 'ApiError',
      status: 200,
      message: 'API returned a non-JSON response',
    })
  })

  it('propagates network failures unchanged', async () => {
    vi.stubGlobal('fetch', fetchMock)
    const failure = new TypeError('fetch failed')
    fetchMock.mockRejectedValue(failure)

    await expect(apiFetch('/anime')).rejects.toBe(failure)
  })
})
