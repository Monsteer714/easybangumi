import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TaskState } from '@prisma/client'
import type { QbittorrentService } from '../acquisitions/qbittorrent.client'
import type { IdentifyService, ParsedRelease } from '../acquisitions/identify.service'
import type { CatalogImportService } from '../catalog/catalog-import.service'
import type { RssService } from '../acquisitions/rss.service'
import type { JobsService } from '../jobs/jobs.service'
import type { TranscodeService } from '../media/transcode.service'
import type { PrismaService } from '../prisma/prisma.service'
import { downloadStallReason, PipelineService } from './pipeline.service'

interface StoredTask {
  state: TaskState
  episodeId?: string | null
  progress?: number
  error?: string | null
}

function makePrisma() {
  return {
    downloadTask: {
      findUnique: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    episode: {
      findUnique: vi.fn(),
    },
  }
}

function makePipeline(prisma = makePrisma()) {
  const qbittorrent = {
    isEnabled: vi.fn().mockReturnValue(false),
    addTorrent: vi.fn(),
    listTorrents: vi.fn().mockResolvedValue([]),
    getFiles: vi.fn(),
    deleteTorrent: vi.fn().mockResolvedValue(undefined),
  }
  const identify = {
    identify: vi.fn(),
    parseReleaseName: vi.fn(
      (): ParsedRelease => ({
        title: '',
        normalizedTitle: '',
        season: null,
        episode: null,
        resolution: null,
        group: null,
        year: null,
      }),
    ),
  }
  const catalog = {
    resolveByTitle: vi.fn(),
    ensureEpisode: vi.fn(async (_animeId: string, number: number) => ({
      id: 'episode-1',
      number,
      provisional: false,
    })),
  }
  const transcode = { transcodeEpisode: vi.fn() }
  const rss = { syncFeed: vi.fn() }
  const jobs = {
    enqueueTranscode: vi.fn(),
    enqueueAcquire: vi.fn(),
    enqueueRssSync: vi.fn(),
    getRssSyncJob: vi.fn(),
  }
  const pipeline = new PipelineService(
    prisma as unknown as PrismaService,
    qbittorrent as unknown as QbittorrentService,
    identify as unknown as IdentifyService,
    catalog as unknown as CatalogImportService,
    transcode as unknown as TranscodeService,
    rss as unknown as RssService,
    jobs as unknown as JobsService,
  )
  return { pipeline, prisma, qbittorrent, identify, catalog, transcode, rss, jobs }
}

function queuedTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    state: TaskState.QUEUED,
    magnet: 'magnet:?xt=urn:btih:abc',
    sourceUrl: null,
    animeId: null,
    episodeId: null,
    savePath: null,
    needsReview: false,
    infohash: null,
    title: 'Release',
    ...overrides,
  }
}

describe('downloadStallReason', () => {
  const base = {
    progress: 0,
    dlspeed: 0,
    num_seeds: 0,
    num_complete: 0,
  }
  const noSeedMs = 30 * 60_000
  const stallMs = 60 * 60_000

  it('fails a zero-progress torrent with no seeds after 30 minutes', () => {
    expect(downloadStallReason(base, noSeedMs, noSeedMs, stallMs)).toMatch(
      /No seeds after 30 minutes \(progress 0%\)/,
    )
  })

  it('keeps waiting before the no-seed window', () => {
    expect(
      downloadStallReason(base, noSeedMs - 1, noSeedMs, stallMs),
    ).toBeNull()
  })

  it('fails a below-5% torrent with no seeds after the no-seed window', () => {
    expect(
      downloadStallReason(
        { ...base, progress: 0.03 },
        noSeedMs,
        noSeedMs,
        stallMs,
      ),
    ).toMatch(/No seeds after 30 minutes \(progress 3%\)/)
  })

  it('keeps waiting while data is flowing', () => {
    expect(
      downloadStallReason(
        { ...base, dlspeed: 1_024 },
        60 * 60_000,
        noSeedMs,
        stallMs,
      ),
    ).toBeNull()
  })

  it('fails a below-5% torrent that has seeds but makes no progress', () => {
    expect(
      downloadStallReason(
        { ...base, progress: 0.03, num_seeds: 2, num_complete: 5 },
        stallMs,
        noSeedMs,
        stallMs,
      ),
    ).toMatch(/No progress for 60 minutes \(progress 3%\)/)
  })

  it('treats 4.9% as below the 5% threshold', () => {
    expect(
      downloadStallReason(
        { ...base, progress: 0.049, num_seeds: 2, num_complete: 5 },
        stallMs,
        noSeedMs,
        stallMs,
      ),
    ).toMatch(/No progress for 60 minutes \(progress 4%\)/)
  })

  it.each([0.05, 0.08, 0.4])(
    'never fails a torrent at or above 5%% progress (%s)',
    (progress) => {
      expect(
        downloadStallReason(
          { ...base, progress, num_seeds: 2, num_complete: 5 },
          24 * 60 * 60_000,
          noSeedMs,
          stallMs,
        ),
      ).toBeNull()
    },
  )

  it('never aborts a complete torrent', () => {
    expect(
      downloadStallReason(
        { ...base, progress: 1, num_seeds: 0, num_complete: 0 },
        60 * 60_000,
        noSeedMs,
        stallMs,
      ),
    ).toBeNull()
  })

  it('keeps qBittorrent-queued downloads waiting for an active slot', () => {
    expect(
      downloadStallReason(
        { ...base, state: 'queuedDL' },
        60 * 60_000,
        noSeedMs,
        stallMs,
      ),
    ).toBeNull()
  })

  it('keeps qBittorrent checks from being treated as a dead download', () => {
    expect(
      downloadStallReason(
        { ...base, state: 'checkingDL' },
        60 * 60_000,
        noSeedMs,
        stallMs,
      ),
    ).toBeNull()
  })

  it.each(['stoppedDL', 'pausedDL'])(
    'keeps a user-paused torrent (%s) from being treated as dead',
    (state) => {
      expect(
        downloadStallReason(
          { ...base, progress: 0.4, state },
          60 * 60_000,
          noSeedMs,
          stallMs,
        ),
      ).toBeNull()
    },
  )
})

describe('PipelineService', () => {
  it('reconciles dead torrents even without an active acquisition job', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([
      {
        hash: 'e'.repeat(40),
        name: 'dead.mkv',
        state: 'stalledDL',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0,
        size: 1,
        downloaded: 0,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 86_400,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: Math.floor(Date.now() / 1_000) - 31 * 60,
        completion_on: 0,
        tags: 'easybangumi:task-1',
      },
    ])
    prisma.downloadTask.updateMany.mockResolvedValue({ count: 1 })

    await pipeline.reconcileDownloads()

    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: TaskState.FAILED,
          error: expect.stringMatching(/^STALLED: .*30 minutes/),
        }),
      }),
    )
    expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
  })

  it('keeps a dead-looking torrent during its no-seed grace period', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([
      {
        hash: 'f'.repeat(40),
        name: 'new.mkv',
        state: 'stalledDL',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0,
        size: 1,
        downloaded: 0,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 86_400,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: Math.floor(Date.now() / 1_000),
        completion_on: 0,
        tags: 'easybangumi:task-1',
      },
    ])

    await pipeline.reconcileDownloads()

    expect(prisma.downloadTask.updateMany).not.toHaveBeenCalled()
    expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
  })

  it('fails a stalled torrent without deleting it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      const stalled = {
        hash: 'b'.repeat(40),
        name: 'release.mkv',
        state: 'stalledDL',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0,
        size: 1,
        downloaded: 0,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 86_400,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: 1,
        completion_on: 0,
        tags: 'easybangumi:task-1',
      }
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([stalled])
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

      const run = pipeline.processAcquire('task-1')
      await vi.advanceTimersByTimeAsync(0)
      for (let index = 0; index < 361; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await run

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'task-1',
            state: { in: [TaskState.SCRAPING, TaskState.DOWNLOADING] },
          }),
          data: expect.objectContaining({
            state: TaskState.FAILED,
            error: expect.stringMatching(/^STALLED: .*No seeds after 30 minutes/),
          }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a paused torrent from tripping the stall timer', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      const torrent = {
        hash: 'a'.repeat(40),
        name: 'paused.mkv',
        state: 'stoppedDL',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0.02,
        size: 1,
        downloaded: 0,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 86_400,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: 1,
        completion_on: 0,
        tags: 'easybangumi:task-1',
      }
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([torrent])
      qbittorrent.getFiles.mockResolvedValue([])
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

      const run = pipeline.processAcquire('task-1')
      await vi.advanceTimersByTimeAsync(0)
      // Paused time must not trip the no-progress timer.
      for (let index = 0; index < 72; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()

      // Resuming restarts the no-progress window instead of failing at once.
      torrent.state = 'downloading'
      await vi.advanceTimersByTimeAsync(10_000)
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()

      torrent.state = 'uploading'
      torrent.progress = 1
      await vi.advanceTimersByTimeAsync(10_000)
      await run

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(qbittorrent.getFiles).toHaveBeenCalledWith(torrent.hash)
      expect(prisma.downloadTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TaskState.FAILED,
            error: expect.stringMatching(/no video file/),
          }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats a stoppedUP torrent as complete', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      const torrent = {
        hash: 'b'.repeat(40),
        name: 'seeding.mkv',
        state: 'stoppedUP',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0.6,
        size: 1,
        downloaded: 1,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 0,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: 1,
        completion_on: 1,
        tags: 'easybangumi:task-1',
      }
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([torrent])
      qbittorrent.getFiles.mockResolvedValue([])
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

      const run = pipeline.processAcquire('task-1')
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(5_000)
      await run

      expect(qbittorrent.getFiles).toHaveBeenCalledWith(torrent.hash)
      expect(prisma.downloadTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TaskState.FAILED,
            error: expect.stringMatching(/no video file/),
          }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not count qBittorrent queue time toward the stall timeout', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      const torrent = {
        hash: 'c'.repeat(40),
        name: 'release.mkv',
        state: 'queuedDL',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0,
        size: 1,
        downloaded: 0,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 86_400,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: 1,
        completion_on: 0,
        tags: 'easybangumi:task-1',
      }
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([torrent])
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

      const run = pipeline.processAcquire('task-1')
      await vi.advanceTimersByTimeAsync(0)
      // Ten minutes in qBittorrent's queue must not consume the stall window.
      for (let index = 0; index < 120; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      torrent.state = 'stalledDL'
      // A long stalled period is still inside the 30-minute no-seed grace.
      for (let index = 0; index < 348; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      for (let index = 0; index < 25; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await run

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TaskState.FAILED,
            error: expect.stringMatching(/^STALLED: .*No seeds after 30 minutes/),
          }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts the stall clock when a late torrent first appears', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      const torrent = {
        hash: 'd'.repeat(40),
        name: 'release.mkv',
        state: 'stalledDL',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 0,
        size: 1,
        downloaded: 0,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 86_400,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: 1,
        completion_on: 0,
        tags: 'easybangumi:task-1',
      }
      let visible = false
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockImplementation(async () => (visible ? [torrent] : []))
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

      const run = pipeline.processAcquire('task-1')
      await vi.advanceTimersByTimeAsync(0)
      // Spend almost the whole appearance window without a torrent.
      for (let index = 0; index < 55; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      visible = true
      // The stall clock starts at first observation, not at task start. Stay
      // inside the 30-minute no-seed window after the torrent appears.
      for (let index = 0; index < 348; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      for (let index = 0; index < 24; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await run

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TaskState.FAILED,
            error: expect.stringMatching(/^STALLED: .*No seeds after 30 minutes/),
          }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails a task whose torrent never appears after the appearance window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([])
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

      const run = pipeline.processAcquire('task-1')
      await vi.advanceTimersByTimeAsync(0)
      for (let index = 0; index < 65; index += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await run

      expect(prisma.downloadTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TaskState.FAILED,
            error: expect.stringMatching(/^TIMEOUT: Torrent did not appear/),
          }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers stale in-flight tasks before requeueing QUEUED work', async () => {
    const { pipeline, prisma, jobs } = makePipeline()
    prisma.downloadTask.findMany
      .mockResolvedValueOnce([{ id: 'stale-scrape' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'stale-transcode' }])
      .mockResolvedValueOnce([{ id: 'queued' }])
    prisma.downloadTask.updateMany.mockResolvedValue({ count: 1 })

    await pipeline.reconcileQueuedTasks()

    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'stale-scrape', state: TaskState.SCRAPING }),
        data: expect.objectContaining({ state: TaskState.QUEUED }),
      }),
    )
    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'stale-transcode', state: TaskState.TRANSCODING }),
        data: expect.objectContaining({ state: TaskState.QUEUED }),
      }),
    )
    expect(jobs.enqueueAcquire).toHaveBeenCalledWith('queued')
  })

  it('tags a new torrent with the task id', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.addTorrent.mockRejectedValue(new Error('stop after add'))
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

    await expect(pipeline.processAcquire('task-1')).rejects.toThrow('stop after add')
    expect(qbittorrent.addTorrent).toHaveBeenCalledWith(
      'magnet:?xt=urn:btih:abc',
      undefined,
      undefined,
      'easybangumi:task-1',
    )
  })

  it('does not re-add an existing tagged torrent', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([
      {
        hash: 'b'.repeat(40),
        name: 'release.mkv',
        state: 'uploading',
        category: 'easybangumi',
        save_path: '/downloads',
        progress: 1,
        size: 1,
        downloaded: 1,
        uploaded: 0,
        dlspeed: 0,
        upspeed: 0,
        eta: 0,
        ratio: 0,
        num_seeds: 0,
        num_leechs: 0,
        added_on: 1,
        completion_on: 1,
        tags: 'easybangumi:task-1',
      },
    ])
    qbittorrent.getFiles.mockRejectedValue(new Error('stop after reuse'))
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask({ infohash: null }))

    await expect(pipeline.processAcquire('task-1')).rejects.toThrow('stop after reuse')
    expect(qbittorrent.addTorrent).not.toHaveBeenCalled()
  })

  it('enqueues transcode for an auto-matched download', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-auto-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      let state: TaskState = TaskState.QUEUED
      const { pipeline, prisma, qbittorrent, identify, jobs } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          {
            hash: 'b'.repeat(40),
            name: 'release.mkv',
            state: 'uploading',
            category: 'easybangumi',
            save_path: dir,
            progress: 1,
            size: 1,
            downloaded: 1,
            uploaded: 0,
            dlspeed: 0,
            upspeed: 0,
            eta: 0,
            ratio: 0,
            num_seeds: 0,
            num_leechs: 0,
            added_on: 1,
            completion_on: 1,
            tags: 'easybangumi:task-1',
          },
        ])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: 'video.mkv',
          size: 1,
          progress: 1,
          priority: 1,
          is_seed: true,
          piece_range: [0, 0],
          availability: 1,
        },
      ])
      identify.identify.mockResolvedValue({
        animeId: 'anime-1',
        episodeNumber: 1,
        confidence: 0.85,
        needsReview: false,
      })
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())
      prisma.episode.findUnique.mockResolvedValue({ id: 'episode-1' })
      prisma.downloadTask.update.mockImplementation(
        async ({ data }: { data: { state?: TaskState } }) => {
          if (data.state) state = data.state
          return {}
        },
      )
      prisma.downloadTask.updateMany.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: { state?: { in?: TaskState[] } }
          data: { state?: TaskState }
        }) => {
          const allowed = where.state?.in
          if (allowed && !allowed.includes(state)) return { count: 0 }
          if (data.state) state = data.state
          return { count: 1 }
        },
      )

      await pipeline.processAcquire('task-1')

      expect(state).toBe(TaskState.TRANSCODING)
      expect(jobs.enqueueTranscode).toHaveBeenCalledWith(
        'task-1',
        'episode-1',
        path.join(dir, 'video.mkv'),
      )
    } finally {
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('auto-imports a manual magnet through the Bangumi fallback', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-bangumi-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'episode.mkv'), 'x')
      let state: TaskState = TaskState.QUEUED
      const { pipeline, prisma, qbittorrent, identify, catalog, jobs } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          {
            hash: 'c'.repeat(40),
            name: 'episode.mkv',
            state: 'uploading',
            category: 'easybangumi',
            save_path: dir,
            progress: 1,
            size: 1,
            downloaded: 1,
            uploaded: 0,
            dlspeed: 0,
            upspeed: 0,
            eta: 0,
            ratio: 0,
            num_seeds: 0,
            num_leechs: 0,
            added_on: 1,
            completion_on: 1,
            tags: 'easybangumi:task-1',
          },
        ])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: 'episode.mkv',
          size: 1,
          progress: 1,
          priority: 1,
          is_seed: true,
          piece_range: [0, 0],
          availability: 1,
        },
      ])
      identify.identify.mockResolvedValue({
        animeId: null,
        episodeNumber: 1,
        confidence: 0,
        needsReview: true,
      })
      identify.parseReleaseName.mockReturnValue({
        title: 'New Anime',
        normalizedTitle: 'new anime',
        season: null,
        episode: 1,
        resolution: null,
        group: null,
        year: 2026,
      })
      catalog.resolveByTitle.mockResolvedValue({
        animeId: 'anime-2',
        slug: 'bgm-2',
        titleCn: 'New Anime',
        confidence: 0.85,
        imported: true,
        source: 'bangumi',
      })
      catalog.ensureEpisode.mockResolvedValue({
        id: 'episode-9',
        number: 1,
        provisional: false,
      })
      prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())
      prisma.downloadTask.update.mockImplementation(
        async ({ data }: { data: { state?: TaskState } }) => {
          if (data.state) state = data.state
          return {}
        },
      )
      prisma.downloadTask.updateMany.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: { state?: { in?: TaskState[] } }
          data: { state?: TaskState }
        }) => {
          const allowed = where.state?.in
          if (allowed && !allowed.includes(state)) return { count: 0 }
          if (data.state) state = data.state
          return { count: 1 }
        },
      )

      await pipeline.processAcquire('task-1')

      expect(catalog.resolveByTitle).toHaveBeenCalledWith(
        'New Anime',
        expect.objectContaining({ allowImport: true, year: 2026 }),
      )
      expect(prisma.downloadTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            animeId: 'anime-2',
            episodeId: 'episode-9',
            matchConfidence: 0.85,
            needsReview: false,
          }),
        }),
      )
      expect(state).toBe(TaskState.TRANSCODING)
      expect(jobs.enqueueTranscode).toHaveBeenCalledWith(
        'task-1',
        'episode-9',
        path.join(dir, 'episode.mkv'),
      )
    } finally {
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('trusts an RSS-bound task instead of re-identifying the file', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-rss-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      let state: TaskState = TaskState.QUEUED
      const { pipeline, prisma, qbittorrent, identify, jobs } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          {
            hash: 'b'.repeat(40),
            name: 'release.mkv',
            state: 'uploading',
            category: 'easybangumi',
            save_path: dir,
            progress: 1,
            size: 1,
            downloaded: 1,
            uploaded: 0,
            dlspeed: 0,
            upspeed: 0,
            eta: 0,
            ratio: 0,
            num_seeds: 0,
            num_leechs: 0,
            added_on: 1,
            completion_on: 1,
            tags: 'easybangumi:task-1',
          },
        ])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: 'video.mkv',
          size: 1,
          progress: 1,
          priority: 1,
          is_seed: true,
          piece_range: [0, 0],
          availability: 1,
        },
      ])
      prisma.downloadTask.findUnique.mockResolvedValue(
        queuedTask({
          matchSource: 'RSS_BOUND',
          animeId: 'anime-1',
          episodeId: 'episode-2',
        }),
      )
      prisma.episode.findUnique.mockResolvedValue({
        id: 'episode-2',
        animeId: 'anime-1',
        number: 2,
      })
      prisma.downloadTask.update.mockImplementation(
        async ({ data }: { data: { state?: TaskState } }) => {
          if (data.state) state = data.state
          return {}
        },
      )
      prisma.downloadTask.updateMany.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: { state?: { in?: TaskState[] } }
          data: { state?: TaskState }
        }) => {
          const allowed = where.state?.in
          if (allowed && !allowed.includes(state)) return { count: 0 }
          if (data.state) state = data.state
          return { count: 1 }
        },
      )

      await pipeline.processAcquire('task-1')

      expect(identify.identify).not.toHaveBeenCalled()
      expect(state).toBe(TaskState.TRANSCODING)
      expect(jobs.enqueueTranscode).toHaveBeenCalledWith(
        'task-1',
        'episode-2',
        path.join(dir, 'video.mkv'),
      )
    } finally {
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a NEEDS_REVIEW retry in review instead of trusting a tentative match', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-review-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      const { pipeline, prisma, qbittorrent, identify, jobs } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([
        {
          hash: 'b'.repeat(40),
          name: 'release.mkv',
          state: 'uploading',
          category: 'easybangumi',
          save_path: dir,
          progress: 1,
          size: 1,
          downloaded: 1,
          uploaded: 0,
          dlspeed: 0,
          upspeed: 0,
          eta: 0,
          ratio: 0,
          num_seeds: 0,
          num_leechs: 0,
          added_on: 1,
          completion_on: 1,
          tags: 'easybangumi:task-1',
        },
      ])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: 'video.mkv',
          size: 1,
          progress: 1,
          priority: 1,
          is_seed: true,
          piece_range: [0, 0],
          availability: 1,
        },
      ])
      identify.identify.mockResolvedValue({
        animeId: 'anime-1',
        episodeNumber: 1,
        confidence: 1,
        needsReview: false,
      })
      prisma.downloadTask.findUnique.mockResolvedValue(
        queuedTask({
          state: TaskState.QUEUED,
          needsReview: true,
          animeId: 'anime-1',
          episodeId: 'episode-1',
          savePath: '/downloads/old.mkv',
        }),
      )
      prisma.episode.findUnique.mockResolvedValue({ id: 'episode-1' })

      await pipeline.processAcquire('task-1')

      expect(identify.identify).toHaveBeenCalledWith(
        'video.mkv',
        expect.objectContaining({ animeId: undefined }),
      )
      expect(prisma.downloadTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TaskState.NEEDS_REVIEW,
            needsReview: true,
          }),
        }),
      )
      expect(jobs.enqueueTranscode).not.toHaveBeenCalled()
    } finally {
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('marks a task failed when qBittorrent is not configured', async () => {
    const { pipeline, prisma } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

    await pipeline.processAcquire('task-1')

    expect(prisma.downloadTask.update).toHaveBeenCalledWith({
      where: { id: 'task-1' },
      data: expect.objectContaining({
        state: TaskState.FAILED,
        error: expect.stringContaining('qBittorrent is not configured'),
      }),
    })
  })

  it.each([
    TaskState.READY,
    TaskState.SCRAPING,
    TaskState.DOWNLOADING,
    TaskState.TRANSCODING,
    TaskState.SEEDING,
    TaskState.NEEDS_REVIEW,
  ])('ignores acquire deliveries for a task in %s', async (state) => {
    const { pipeline, prisma, jobs } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue(
      queuedTask({
        state,
        animeId: 'anime-1',
        episodeId: 'episode-1',
        savePath: '/downloads/video.mkv',
      }),
    )

    await pipeline.processAcquire('task-1')

    expect(prisma.downloadTask.updateMany).not.toHaveBeenCalled()
    expect(prisma.downloadTask.update).not.toHaveBeenCalled()
    expect(jobs.enqueueTranscode).not.toHaveBeenCalled()
  })

  it('transcodes immediately for a manually confirmed task', async () => {
    const { pipeline, prisma, jobs } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue(
      queuedTask({
        state: TaskState.IDENTIFYING,
        animeId: 'anime-1',
        episodeId: 'episode-1',
        savePath: '/downloads/video.mkv',
      }),
    )

    await pipeline.processAcquire('task-1')

    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'task-1',
        state: {
          in: [
            TaskState.QUEUED,
            TaskState.SCRAPING,
            TaskState.DOWNLOADING,
            TaskState.FAILED,
            TaskState.IDENTIFYING,
          ],
        },
      },
      data: { state: TaskState.TRANSCODING, error: null },
    })
    expect(jobs.enqueueTranscode).toHaveBeenCalledWith(
      'task-1',
      'episode-1',
      '/downloads/video.mkv',
    )
  })

  it('does not enqueue a transcode when another delivery already claimed the task', async () => {
    const { pipeline, prisma, jobs } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue(
      queuedTask({
        state: TaskState.IDENTIFYING,
        animeId: 'anime-1',
        episodeId: 'episode-1',
        savePath: '/downloads/video.mkv',
      }),
    )
    prisma.downloadTask.updateMany.mockResolvedValue({ count: 0 })

    await pipeline.processAcquire('task-1')

    expect(jobs.enqueueTranscode).not.toHaveBeenCalled()
  })

  it('marks only the owning task READY after a successful transcode', async () => {
    const { pipeline, prisma, transcode } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue({
      state: TaskState.TRANSCODING,
      episodeId: 'episode-1',
    })
    transcode.transcodeEpisode.mockResolvedValue({ state: 'READY', hlsPath: 'hls/a/e/master.m3u8' })

    await pipeline.processTranscode('task-1', 'episode-1', '/downloads/video.mkv')

    expect(transcode.transcodeEpisode).toHaveBeenCalledWith({
      episodeId: 'episode-1',
      sourcePath: '/downloads/video.mkv',
    })
    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'task-1',
        state: { in: [TaskState.TRANSCODING, TaskState.FAILED] },
      },
      data: { state: TaskState.READY, progress: 100, error: null },
    })
  })

  it('marks only the owning task FAILED and rethrows when transcoding fails', async () => {
    const { pipeline, prisma, transcode } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue({
      state: TaskState.TRANSCODING,
      episodeId: 'episode-1',
    })
    transcode.transcodeEpisode.mockRejectedValue(new Error('ffmpeg failed'))

    await expect(
      pipeline.processTranscode('task-1', 'episode-1', '/downloads/video.mkv'),
    ).rejects.toThrow('ffmpeg failed')
    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'task-1',
        state: { in: [TaskState.TRANSCODING, TaskState.FAILED] },
      },
      data: { state: TaskState.FAILED, error: 'ffmpeg failed' },
    })
  })

  it('keeps another task for the same episode intact when one succeeds and one fails', async () => {
    const tasks = new Map<string, StoredTask>([
      ['task-a', { state: TaskState.TRANSCODING, episodeId: 'episode-1' }],
      ['task-b', { state: TaskState.TRANSCODING, episodeId: 'episode-1' }],
    ])
    const prisma = makePrisma()
    prisma.downloadTask.findUnique.mockImplementation(async (args: { where: { id: string } }) => {
      const task = tasks.get(args.where.id)
      return task ? { ...task } : null
    })
    prisma.downloadTask.updateMany.mockImplementation(
      async (args: {
        where: { id: string; state?: { in: TaskState[] } }
        data: Partial<StoredTask>
      }) => {
        const task = tasks.get(args.where.id)
        if (!task) return { count: 0 }
        if (args.where.state?.in && !args.where.state.in.includes(task.state)) {
          return { count: 0 }
        }
        Object.assign(task, args.data)
        return { count: 1 }
      },
    )
    const { pipeline, transcode } = makePipeline(prisma)
    transcode.transcodeEpisode
      .mockResolvedValueOnce({ state: 'READY', hlsPath: 'hls/a/episode-1/master.m3u8' })
      .mockRejectedValueOnce(new Error('second release failed'))

    await pipeline.processTranscode('task-a', 'episode-1', '/downloads/a.mkv')
    await expect(
      pipeline.processTranscode('task-b', 'episode-1', '/downloads/b.mkv'),
    ).rejects.toThrow('second release failed')

    expect(tasks.get('task-a')).toMatchObject({ state: TaskState.READY, progress: 100 })
    expect(tasks.get('task-b')).toMatchObject({
      state: TaskState.FAILED,
      error: 'second release failed',
    })
  })

  it('skips a transcode delivery for a task that is already READY', async () => {
    const { pipeline, prisma, transcode } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue({
      state: TaskState.READY,
      episodeId: 'episode-1',
    })

    await pipeline.processTranscode('task-1', 'episode-1', '/downloads/video.mkv')

    expect(transcode.transcodeEpisode).not.toHaveBeenCalled()
    expect(prisma.downloadTask.updateMany).not.toHaveBeenCalled()
  })

  it('requeues persisted QUEUED tasks on startup', async () => {
    const { pipeline, prisma, jobs } = makePipeline()
    prisma.downloadTask.findMany.mockResolvedValue([{ id: 'task-1' }, { id: 'task-2' }])

    await pipeline.reconcileQueuedTasks()

    expect(prisma.downloadTask.findMany).toHaveBeenCalledWith({
      where: { state: TaskState.QUEUED },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: 1_000,
    })
    expect(jobs.enqueueAcquire).toHaveBeenCalledWith('task-1')
    expect(jobs.enqueueAcquire).toHaveBeenCalledWith('task-2')
  })

  it('returns the RSS sync summary from the job', async () => {
    const { pipeline, rss } = makePipeline()
    const summary = { feeds: [], created: 1, skipped: 2, review: 0, failed: 0 }
    rss.syncFeed.mockResolvedValue(summary)

    await expect(pipeline.processRss('feed-1', 5)).resolves.toBe(summary)
    expect(rss.syncFeed).toHaveBeenCalledWith('feed-1', 5)
  })
})
