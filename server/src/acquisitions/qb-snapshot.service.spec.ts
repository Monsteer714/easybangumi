import { afterEach, describe, expect, it, vi } from 'vitest'
import { QbSnapshotService } from './qb-snapshot.service'
import type { QbittorrentService, QbittorrentTorrent } from './qbittorrent.client'

function torrent(hash: string, state = 'downloading'): QbittorrentTorrent {
  return {
    hash,
    name: 'release.mkv',
    state,
    category: '',
    save_path: '/downloads',
    progress: 0.5,
    size: 1,
    downloaded: 0,
    uploaded: 0,
    dlspeed: 0,
    upspeed: 0,
    eta: 0,
    ratio: 0,
    num_seeds: 0,
    num_leechs: 0,
    added_on: 0,
    completion_on: 0,
  }
}

function makeService() {
  const qbittorrent = {
    isEnabled: vi.fn(() => true),
    listTorrents: vi.fn(async () => [torrent('a'.repeat(40))]),
  }
  const service = new QbSnapshotService(qbittorrent as unknown as QbittorrentService)
  return { service, qbittorrent }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('QbSnapshotService', () => {
  it('returns a stale empty snapshot when qBittorrent is disabled', async () => {
    const { service, qbittorrent } = makeService()
    qbittorrent.isEnabled.mockReturnValue(false)

    const snapshot = await service.getSnapshot()

    expect(snapshot.stale).toBe(true)
    expect(snapshot.torrents).toEqual([])
    expect(qbittorrent.listTorrents).not.toHaveBeenCalled()
  })

  it('serves the cached snapshot for three seconds', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { service, qbittorrent } = makeService()

    await service.getSnapshot()
    vi.setSystemTime(new Date('2026-01-01T00:00:02Z'))
    await service.getSnapshot()

    expect(qbittorrent.listTorrents).toHaveBeenCalledTimes(1)
  })

  it('refreshes after the TTL or when forced', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { service, qbittorrent } = makeService()

    await service.getSnapshot()
    vi.setSystemTime(new Date('2026-01-01T00:00:04Z'))
    await service.getSnapshot()
    await service.getSnapshot({ force: true })

    expect(qbittorrent.listTorrents).toHaveBeenCalledTimes(3)
  })

  it('shares one in-flight request between concurrent callers', async () => {
    let resolveList!: (value: QbittorrentTorrent[]) => void
    const { service, qbittorrent } = makeService()
    qbittorrent.listTorrents.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve
        }),
    )

    const first = service.getSnapshot()
    const second = service.getSnapshot()
    resolveList([torrent('b'.repeat(40))])

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ stale: false }),
      expect.objectContaining({ stale: false }),
    ])
    expect(qbittorrent.listTorrents).toHaveBeenCalledTimes(1)
  })

  it('keeps the last snapshot and marks it stale on failure', async () => {
    const { service, qbittorrent } = makeService()

    const fresh = await service.getSnapshot()
    expect(fresh.stale).toBe(false)
    qbittorrent.listTorrents.mockRejectedValueOnce(new Error('qB down'))
    const stale = await service.getSnapshot({ force: true })

    expect(stale.stale).toBe(true)
    expect(stale.error).toContain('qB down')
    expect(stale.torrents).toEqual(fresh.torrents)
  })
})
