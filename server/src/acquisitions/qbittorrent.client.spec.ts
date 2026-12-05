import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../common/env', () => ({
  env: {
    QBITTORRENT_URL: 'http://qb.local:8080',
    QBITTORRENT_USERNAME: 'admin',
    QBITTORRENT_PASSWORD: 'secret',
    QBITTORRENT_CATEGORY: 'easybangumi',
  },
}))

import { QbittorrentService } from './qbittorrent.client'

function loginResponse(status: number, body: string | null = null): Response {
  return new Response(body, {
    status,
    headers: { 'set-cookie': 'SID=test; Path=/; HttpOnly' },
  })
}

describe('QbittorrentService login', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('accepts the 204 empty response used by qBittorrent 5.3', async () => {
    const fetchMock = vi.fn().mockResolvedValue(loginResponse(204))
    vi.stubGlobal('fetch', fetchMock)

    await expect(new QbittorrentService().login()).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      'http://qb.local:8080/api/v2/auth/login',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('accepts the legacy 200 "Ok." response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(loginResponse(200, 'Ok.')))

    await expect(new QbittorrentService().login()).resolves.toBeUndefined()
  })

  it('rejects an invalid-credentials response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(loginResponse(401, 'Unauthorized')))

    await expect(new QbittorrentService().login()).rejects.toThrow(
      /qBittorrent login failed/,
    )
  })
})
