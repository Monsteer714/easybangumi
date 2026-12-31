import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from './client'
import { getBangumiStatus, retryBangumi, startBangumi, unbindBangumi } from './bangumi'

vi.mock('./client', () => ({ apiFetch: vi.fn() }))

const mockedFetch = vi.mocked(apiFetch)

beforeEach(() => {
  mockedFetch.mockReset()
})

describe('Bangumi account API', () => {
  it('starts linking with the return path and abort signal', async () => {
    mockedFetch.mockResolvedValue({ authorizeUrl: 'https://bgm.test/oauth/authorize' })
    const controller = new AbortController()

    await expect(startBangumi({ returnTo: '/library?tab=1' }, controller.signal)).resolves.toEqual({
      authorizeUrl: 'https://bgm.test/oauth/authorize',
    })
    expect(mockedFetch).toHaveBeenCalledWith('/auth/bangumi/start', {
      method: 'POST',
      json: { returnTo: '/library?tab=1' },
      signal: controller.signal,
    })
  })

  it('loads status, unbinds, and retries through the contract paths', async () => {
    const controller = new AbortController()
    mockedFetch.mockResolvedValueOnce({ enabled: true, linked: false })
    await getBangumiStatus(controller.signal)
    expect(mockedFetch).toHaveBeenLastCalledWith('/auth/bangumi/status', {
      signal: controller.signal,
    })

    mockedFetch.mockResolvedValueOnce({ ok: true })
    await expect(unbindBangumi()).resolves.toEqual({ ok: true })
    expect(mockedFetch).toHaveBeenLastCalledWith('/auth/bangumi/unbind', { method: 'POST' })

    mockedFetch.mockResolvedValueOnce({ requeued: 2 })
    await expect(retryBangumi()).resolves.toEqual({ requeued: 2 })
    expect(mockedFetch).toHaveBeenLastCalledWith('/auth/bangumi/retry', { method: 'POST' })
  })
})
