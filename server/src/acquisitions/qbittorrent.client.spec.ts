import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../common/env', () => ({
  env: {
    QBITTORRENT_URL: 'http://qb.local:8080',
    QBITTORRENT_USERNAME: 'admin',
    QBITTORRENT_PASSWORD: 'secret',
    QBITTORRENT_CATEGORY: 'easybangumi',
  },
}))

vi.mock('./rss.service', () => ({
  fetchPublicHttpBuffer: vi.fn(),
}))

import { BadGatewayException } from '@nestjs/common'
import {
  DuplicateTorrentError,
  QbittorrentService,
  isTorrentStoppedState,
} from './qbittorrent.client'
import { fetchPublicHttpBuffer } from './rss.service'

const fetchPublicHttpBufferMock = vi.mocked(fetchPublicHttpBuffer)

afterEach(() => {
  vi.unstubAllGlobals()
  fetchPublicHttpBufferMock.mockReset()
})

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

    await expect(new QbittorrentService().login()).rejects.toThrow(/qBittorrent login failed/)
  })
})

function v1TorrentFile(): Buffer {
  const info = Buffer.concat([
    Buffer.from('d6:lengthi123e4:name8:test.mp46:pieces20:'),
    Buffer.from('01234567890123456789'),
    Buffer.from('12:piece lengthi16384ee'),
  ])
  return Buffer.concat([Buffer.from('d4:info'), info, Buffer.from('e')])
}

describe('QbittorrentService torrent sources', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches an HTTP torrent once, returns its infohash, and uploads it as a file', async () => {
    fetchPublicHttpBufferMock.mockResolvedValue({
      url: 'https://mikanani.me/Download/test.torrent',
      buffer: v1TorrentFile(),
      contentType: 'application/x-bittorrent',
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success_count: 1, failure_count: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const result = await new QbittorrentService().addTorrent(
      'https://mikanani.me/Download/test.torrent',
      '/downloads',
      undefined,
      'easybangumi:task-1',
    )

    expect(result).toEqual({ infohash: '7161be9b4746b973cc894f0322eb6abce6e9e831' })
    expect(fetchPublicHttpBufferMock).toHaveBeenCalledWith(
      'https://mikanani.me/Download/test.torrent',
      expect.objectContaining({ label: 'Torrent URL' }),
    )
    expect(fetchPublicHttpBufferMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://qb.local:8080/api/v2/auth/login')
    const addCall = fetchMock.mock.calls[1]
    expect(addCall?.[0]).toBe('http://qb.local:8080/api/v2/torrents/add')
    expect(addCall?.[1]).toMatchObject({ method: 'POST' })
    const form = addCall?.[1]?.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect(form.get('savepath')).toBe('/downloads')
    expect(form.get('tags')).toBe('easybangumi:task-1')
    expect(form.get('torrents')).toBeInstanceOf(Blob)
  })

  it('prepares an HTTP torrent without uploading it so callers can dedupe first', async () => {
    fetchPublicHttpBufferMock.mockResolvedValue({
      url: 'https://mikanani.me/Download/test.torrent',
      buffer: v1TorrentFile(),
      contentType: 'application/x-bittorrent',
    })
    vi.stubGlobal('fetch', vi.fn())

    const prepared = await new QbittorrentService().prepareTorrentSource(
      'https://mikanani.me/Download/test.torrent',
    )

    expect(prepared).toMatchObject({
      kind: 'file',
      name: 'test.torrent',
      infohash: '7161be9b4746b973cc894f0322eb6abce6e9e831',
    })
    expect(fetchPublicHttpBufferMock).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('returns a magnet infohash and maps qB 409 to DuplicateTorrentError', async () => {
    const hash = '0123456789abcdef0123456789abcdef01234567'
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }))
    vi.stubGlobal('fetch', fetchMock)

    const service = new QbittorrentService()
    const prepared = await service.prepareTorrentSource(`magnet:?xt=urn:btih:${hash}`)
    expect(prepared).toEqual({
      kind: 'magnet',
      url: `magnet:?xt=urn:btih:${hash}`,
      infohash: hash,
    })
    let caught: unknown
    try {
      await service.addPreparedTorrent(prepared, undefined, undefined, 'easybangumi:task-1')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DuplicateTorrentError)
    expect(caught).toMatchObject({ infohash: hash, qbStatus: 409 })
  })

  it('keeps generic 409 behavior when an HTTP torrent infohash cannot be parsed', async () => {
    fetchPublicHttpBufferMock.mockResolvedValue({
      url: 'https://mikanani.me/Download/test.torrent',
      buffer: Buffer.from('d4:infod12:meta versioni2e4:name4:testee'),
      contentType: 'application/x-bittorrent',
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('Conflict', { status: 409 }))
    vi.stubGlobal('fetch', fetchMock)

    const service = new QbittorrentService()
    const prepared = await service.prepareTorrentSource('https://mikanani.me/Download/test.torrent')
    expect(prepared).toMatchObject({
      kind: 'file',
      infohash: null,
      infohashError: expect.stringContaining('missing v1 pieces metadata'),
    })
    await expect(
      service.addPreparedTorrent(prepared, undefined, undefined, 'easybangumi:task-1'),
    ).rejects.toBeInstanceOf(BadGatewayException)
  })

  it('treats a missing torrent as already deleted', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(new QbittorrentService().deleteTorrent('a'.repeat(40))).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[1]?.[0]).toBe('http://qb.local:8080/api/v2/torrents/delete')
  })

  it('rejects an HTML response instead of uploading it', async () => {
    fetchPublicHttpBufferMock.mockResolvedValue({
      url: 'https://mikanani.me/Download/test.torrent',
      buffer: Buffer.from('<html>login</html>'),
      contentType: 'text/html',
    })

    await expect(
      new QbittorrentService().addTorrent('https://mikanani.me/Download/test.torrent'),
    ).rejects.toThrow(/HTML/)
  })

  it('rejects an oversized HTTP torrent before uploading it', async () => {
    fetchPublicHttpBufferMock.mockRejectedValue(new BadGatewayException('Torrent URL is too large'))

    await expect(
      new QbittorrentService().addTorrent('https://mikanani.me/Download/test.torrent'),
    ).rejects.toThrow(/too large/)
  })

  it('keeps magnet links on the URL form path', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('Ok.', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await new QbittorrentService().addTorrent(
      'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
      '/downloads',
      undefined,
      'tag',
    )

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const addCall = fetchMock.mock.calls[1]
    const headers = new Headers(addCall?.[1]?.headers)
    expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(String(addCall?.[1]?.body)).toContain('urls=magnet')
  })
})

describe('isTorrentStoppedState', () => {
  it('recognizes qBittorrent 5 stopped states and legacy paused states', () => {
    expect(isTorrentStoppedState('stoppedDL')).toBe(true)
    expect(isTorrentStoppedState('stoppedUP')).toBe(true)
    expect(isTorrentStoppedState('pausedDL')).toBe(true)
    expect(isTorrentStoppedState('pausedUP')).toBe(true)
  })

  it('does not treat active, queued, or unknown states as stopped', () => {
    expect(isTorrentStoppedState('downloading')).toBe(false)
    expect(isTorrentStoppedState('uploading')).toBe(false)
    expect(isTorrentStoppedState('queuedDL')).toBe(false)
    expect(isTorrentStoppedState('stalledDL')).toBe(false)
    expect(isTorrentStoppedState(undefined)).toBe(false)
  })
})

describe('QbittorrentService torrent controls', () => {
  const HASH = '0123456789abcdef0123456789abcdef01234567'

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('pauses through the qBittorrent 5 stop endpoint', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await new QbittorrentService().pauseTorrent(HASH)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const controlCall = fetchMock.mock.calls[1]
    expect(controlCall?.[0]).toBe('http://qb.local:8080/api/v2/torrents/stop')
    expect(controlCall?.[1]).toMatchObject({ method: 'POST' })
    expect(String(controlCall?.[1]?.body)).toBe(`hashes=${HASH}`)
  })

  it('resumes through the qBittorrent 5 start endpoint', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await new QbittorrentService().resumeTorrent(HASH)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const controlCall = fetchMock.mock.calls[1]
    expect(controlCall?.[0]).toBe('http://qb.local:8080/api/v2/torrents/start')
    expect(String(controlCall?.[1]?.body)).toBe(`hashes=${HASH}`)
  })

  it('falls back to pause when stop is not available', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await new QbittorrentService().pauseTorrent(HASH)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1]?.[0]).toBe('http://qb.local:8080/api/v2/torrents/stop')
    expect(fetchMock.mock.calls[2]?.[0]).toBe('http://qb.local:8080/api/v2/torrents/pause')
    expect(String(fetchMock.mock.calls[2]?.[1]?.body)).toBe(`hashes=${HASH}`)
  })

  it('falls back to resume when start is not available', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await new QbittorrentService().resumeTorrent(HASH)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1]?.[0]).toBe('http://qb.local:8080/api/v2/torrents/start')
    expect(fetchMock.mock.calls[2]?.[0]).toBe('http://qb.local:8080/api/v2/torrents/resume')
  })

  it('does not fall back when stop fails for an unrelated reason', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(loginResponse(204))
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(new QbittorrentService().pauseTorrent(HASH)).rejects.toThrow(/status 500/)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
