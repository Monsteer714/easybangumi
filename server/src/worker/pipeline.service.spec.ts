import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Logger } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { TaskState } from '@prisma/client'
import type { QbSnapshot, QbSnapshotService } from '../acquisitions/qb-snapshot.service'
import {
  DuplicateTorrentError,
  type PreparedTorrentSource,
  type QbittorrentService,
} from '../acquisitions/qbittorrent.client'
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
  const prisma = {
    downloadTask: {
      findUnique: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      delete: vi.fn().mockResolvedValue({}),
    },
    episode: {
      findUnique: vi.fn(),
    },
    anime: {
      findUnique: vi.fn().mockResolvedValue({
        titleCn: 'Release',
        episodeOffset: 0,
        totalEpisodes: null,
      }),
    },
    rssItem: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: vi.fn(async (callback: (tx: typeof prisma) => Promise<unknown>) =>
      callback(prisma),
    ),
  }
  return prisma
}

function makePipeline(prisma = makePrisma()) {
  const qbittorrent = {
    isEnabled: vi.fn().mockReturnValue(false),
    prepareTorrentSource: vi.fn(async (source: string): Promise<PreparedTorrentSource> => ({
      kind: 'magnet',
      url: source,
      infohash: 'a'.repeat(40),
    })),
    addPreparedTorrent: vi.fn().mockResolvedValue({ infohash: 'a'.repeat(40) }),
    listTorrents: vi.fn().mockResolvedValue([]),
    getFiles: vi.fn(),
    deleteTorrent: vi.fn().mockResolvedValue(undefined),
  }
  const identify = {
    identify: vi.fn(),
    parseReleaseName: vi.fn((): ParsedRelease => ({
      title: '',
      normalizedTitle: '',
      season: null,
      episode: null,
      resolution: null,
      group: null,
      year: null,
    })),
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
  const cancelledTaskIds = new Set<string>()
  const jobs = {
    enqueueTranscode: vi.fn(),
    enqueueAcquire: vi.fn(),
    enqueueRssSync: vi.fn(),
    getRssSyncJob: vi.fn(),
    cancelTask: vi.fn(async (taskId: string) => {
      cancelledTaskIds.add(taskId)
    }),
    clearTaskCancellation: vi.fn(async (taskId: string) => {
      cancelledTaskIds.delete(taskId)
    }),
    isTaskCancelled: vi.fn(async (taskId: string) => cancelledTaskIds.has(taskId)),
    getCancelledTaskIds: vi.fn(
      async (taskIds: string[]) =>
        new Set(taskIds.filter((taskId) => cancelledTaskIds.has(taskId))),
    ),
  }
  const qbSnapshot = {
    getSnapshot: vi.fn(async (): Promise<QbSnapshot> => {
      if (!qbittorrent.isEnabled()) {
        return {
          torrents: [],
          fetchedAt: Date.now(),
          stale: true,
          error: 'qBittorrent integration is disabled',
        }
      }
      try {
        const torrents = await qbittorrent.listTorrents()
        return { torrents, fetchedAt: Date.now(), stale: false, error: null }
      } catch (error) {
        return {
          torrents: [],
          fetchedAt: Date.now(),
          stale: true,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
  }
  const pipeline = new PipelineService(
    prisma as unknown as PrismaService,
    qbittorrent as unknown as QbittorrentService,
    qbSnapshot as unknown as QbSnapshotService,
    identify as unknown as IdentifyService,
    catalog as unknown as CatalogImportService,
    transcode as unknown as TranscodeService,
    rss as unknown as RssService,
    jobs as unknown as JobsService,
  )
  return {
    pipeline,
    prisma,
    qbittorrent,
    qbSnapshot,
    identify,
    catalog,
    transcode,
    rss,
    jobs,
    cancelledTaskIds,
  }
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
    progress: 0,
    ...overrides,
  }
}

function torrent(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  }
}

/**
 * Stateful download-task mock for the add/monitor split. The monitor re-reads
 * tasks on every tick, so a plain findUnique mock is not enough.
 */
function makeStatefulPipeline(initialTasks: Array<Record<string, unknown>>) {
  const tasks = new Map(initialTasks.map((task) => [String(task.id), { ...task }]))
  const prisma = makePrisma()
  prisma.downloadTask.findUnique.mockImplementation(
    async (args: { where: { id: string } }) => tasks.get(args.where.id) ?? null,
  )
  prisma.downloadTask.findMany.mockImplementation(
    async (args: { where?: { state?: { in?: TaskState[] } } } = {}) => {
      const states = args.where?.state?.in
      return [...tasks.values()].filter(
        (task) => !states || states.includes(task.state as TaskState),
      )
    },
  )
  prisma.downloadTask.update.mockImplementation(
    async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      const task = tasks.get(args.where.id)
      if (!task) return null
      Object.assign(task, args.data)
      return task
    },
  )
  prisma.downloadTask.updateMany.mockImplementation(
    async (args: {
      where: { id?: string; state?: { in?: TaskState[] } }
      data: Record<string, unknown>
    }) => {
      const task = args.where.id ? tasks.get(args.where.id) : undefined
      if (!task) return { count: 0 }
      const states = args.where.state?.in
      if (states && !states.includes(task.state as TaskState)) return { count: 0 }
      Object.assign(task, args.data)
      return { count: 1 }
    },
  )
  return { ...makePipeline(prisma), tasks }
}

async function runMonitor(pipeline: PipelineService, ticks = 1, advanceMs = 5_000): Promise<void> {
  for (let index = 0; index < ticks; index += 1) {
    await pipeline.monitorDownloads()
    if (advanceMs > 0) await vi.advanceTimersByTimeAsync(advanceMs)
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
    expect(downloadStallReason(base, noSeedMs - 1, noSeedMs, stallMs)).toBeNull()
  })

  it('fails a below-5% torrent with no seeds after the no-seed window', () => {
    expect(downloadStallReason({ ...base, progress: 0.03 }, noSeedMs, noSeedMs, stallMs)).toMatch(
      /No seeds after 30 minutes \(progress 3%\)/,
    )
  })

  it('keeps waiting while data is flowing', () => {
    expect(
      downloadStallReason({ ...base, dlspeed: 1_024 }, 60 * 60_000, noSeedMs, stallMs),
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

  it.each([0.05, 0.08, 0.4])('never fails a torrent at or above 5%% progress (%s)', (progress) => {
    expect(
      downloadStallReason(
        { ...base, progress, num_seeds: 2, num_complete: 5 },
        24 * 60 * 60_000,
        noSeedMs,
        stallMs,
      ),
    ).toBeNull()
  })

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
      downloadStallReason({ ...base, state: 'queuedDL' }, 60 * 60_000, noSeedMs, stallMs),
    ).toBeNull()
  })

  it('keeps qBittorrent checks from being treated as a dead download', () => {
    expect(
      downloadStallReason({ ...base, state: 'checkingDL' }, 60 * 60_000, noSeedMs, stallMs),
    ).toBeNull()
  })

  it.each(['stoppedDL', 'pausedDL'])(
    'keeps a user-paused torrent (%s) from being treated as dead',
    (state) => {
      expect(
        downloadStallReason({ ...base, progress: 0.4, state }, 60 * 60_000, noSeedMs, stallMs),
      ).toBeNull()
    },
  )
})

describe('PipelineService', () => {
  it('fails a stalled torrent from the monitor loop without deleting it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([torrent()])

      await runMonitor(pipeline, 361)

      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: expect.stringMatching(/^STALLED: .*30 minutes/),
      })
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a stalled torrent during its no-seed grace period', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([torrent()])

      await runMonitor(pipeline, 359)

      expect(tasks.get('task-1')?.state).toBe(TaskState.DOWNLOADING)
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a paused torrent from tripping the stall timer', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const media = torrent({ state: 'stoppedDL', progress: 0.02 })
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
      qbittorrent.getFiles.mockResolvedValue([])

      // Paused time must not consume the no-progress timer.
      await runMonitor(pipeline, 720)
      expect(tasks.get('task-1')?.state).toBe(TaskState.DOWNLOADING)
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()

      // Resuming restarts the no-progress window instead of failing at once.
      media.state = 'downloading'
      await runMonitor(pipeline, 2)
      expect(tasks.get('task-1')?.state).toBe(TaskState.DOWNLOADING)
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()

      media.state = 'uploading'
      media.progress = 1
      await runMonitor(pipeline, 1)

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(qbittorrent.getFiles).toHaveBeenCalledWith(media.hash)
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: expect.stringMatching(/no video file/),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats a stoppedUP torrent as complete', async () => {
    const media = torrent({
      state: 'stoppedUP',
      progress: 0.6,
      completion_on: 1,
      eta: 0,
    })
    const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
      queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
    ])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([media])
    qbittorrent.getFiles.mockResolvedValue([])

    await pipeline.monitorDownloads()

    expect(qbittorrent.getFiles).toHaveBeenCalledWith(media.hash)
    expect(tasks.get('task-1')).toMatchObject({
      state: TaskState.FAILED,
      error: expect.stringMatching(/no video file/),
    })
  })

  it('logs torrent and file diagnostics when finalize cannot select a video', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const media = torrent({ state: 'uploading', progress: 1 })
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: 'release.mp4',
          size: 100,
          progress: 0.998,
          priority: 1,
          is_seed: false,
          piece_range: [0, 0],
          availability: 0,
        },
      ])

      await pipeline.monitorDownloads()

      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: 'Download finished but no video file was found',
      })
      const diagnostic = warn.mock.calls
        .map((call) => String(call[0]))
        .find((message) => message.includes('could not select a complete video file'))
      expect(diagnostic).toContain('task-1')
      expect(diagnostic).toContain('state=uploading')
      expect(diagnostic).toContain('progress=1')
      expect(diagnostic).toContain('"name":"release.mp4"')
      expect(diagnostic).toContain('"progress":0.998')
      expect(diagnostic).toContain('"totalFiles":1')
    } finally {
      warn.mockRestore()
    }
  })

  it('logs and rejects a finalize file outside the download root', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const media = torrent({ state: 'uploading', progress: 1, save_path: '/downloads' })
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: '../escape.mkv',
          size: 100,
          progress: 1,
          priority: 1,
          is_seed: true,
          piece_range: [0, 0],
          availability: 1,
        },
      ])

      await pipeline.monitorDownloads()

      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: 'Downloaded file is outside the download root',
      })
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('file is outside the download root'),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('logs and rejects a finalize file missing on disk', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-missing-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const media = torrent({ state: 'uploading', progress: 1, save_path: dir })
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: 'missing.mkv',
          size: 100,
          progress: 1,
          priority: 1,
          is_seed: true,
          piece_range: [0, 0],
          availability: 1,
        },
      ])

      await pipeline.monitorDownloads()

      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: 'Downloaded video file is missing on disk',
      })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('selected file is missing on disk'))
    } finally {
      warn.mockRestore()
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not count qBittorrent queue time toward the stall timeout', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const media = torrent({ state: 'queuedDL' })
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])

      // Ten minutes in qBittorrent's queue must not consume the stall window.
      await runMonitor(pipeline, 120)
      media.state = 'stalledDL'
      // A long stalled period is still inside the 30-minute no-seed grace.
      await runMonitor(pipeline, 348)
      expect(tasks.get('task-1')?.state).toBe(TaskState.DOWNLOADING)
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()

      await runMonitor(pipeline, 24)

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: expect.stringMatching(/^STALLED: .*No seeds after 30 minutes/),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts the stall clock when a late torrent first appears', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const media = torrent()
      let visible = false
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.SCRAPING }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockImplementation(async () => (visible ? [media] : []))

      // Spend almost the whole appearance window without a torrent.
      await runMonitor(pipeline, 55)
      visible = true
      // The stall clock starts at first observation, not at task start. Stay
      // inside the 30-minute no-seed window after the torrent appears.
      await runMonitor(pipeline, 348)
      expect(tasks.get('task-1')?.state).toBe(TaskState.DOWNLOADING)
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()

      await runMonitor(pipeline, 24)

      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: expect.stringMatching(/^STALLED: .*No seeds after 30 minutes/),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails a task whose torrent never appears after the appearance window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([])

      await runMonitor(pipeline, 61)

      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.FAILED,
        error: expect.stringMatching(/^TIMEOUT: Torrent did not appear/),
      })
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
    qbittorrent.addPreparedTorrent.mockRejectedValue(new Error('stop after add'))
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

    await expect(pipeline.processAcquire('task-1')).rejects.toThrow('stop after add')
    expect(qbittorrent.prepareTorrentSource).toHaveBeenCalledWith('magnet:?xt=urn:btih:abc')
    expect(qbittorrent.addPreparedTorrent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'magnet',
        url: 'magnet:?xt=urn:btih:abc',
        infohash: 'a'.repeat(40),
      }),
      undefined,
      undefined,
      'easybangumi:task-1',
    )
  })

  it('does not re-add an existing tagged torrent', async () => {
    const media = torrent({
      state: 'uploading',
      progress: 1,
      completion_on: 1,
      eta: 0,
    })
    const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([queuedTask()])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([media])
    qbittorrent.getFiles.mockRejectedValue(new Error('stop after reuse'))

    await pipeline.processAcquire('task-1')

    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(tasks.get('task-1')?.state).toBe(TaskState.DOWNLOADING)

    await pipeline.monitorDownloads()

    expect(qbittorrent.getFiles).toHaveBeenCalledWith(media.hash)
    expect(tasks.get('task-1')).toMatchObject({
      state: TaskState.FAILED,
      error: 'stop after reuse',
    })
  })

  it('adopts a tagged torrent when the stored hash is stale', async () => {
    const media = torrent({
      hash: 'd'.repeat(40),
      state: 'downloading',
      progress: 0.3,
    })
    const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
      queuedTask({ infohash: 'c'.repeat(40) }),
    ])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'magnet',
      url: 'magnet:?xt=urn:btih:abc',
      infohash: 'c'.repeat(40),
    })
    qbittorrent.listTorrents.mockResolvedValue([media])

    await pipeline.processAcquire('task-1')

    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(tasks.get('task-1')).toMatchObject({
      state: TaskState.DOWNLOADING,
      infohash: media.hash,
      progress: 30,
    })
  })

  it('re-adopts a tagged torrent when the stored hash is stale', async () => {
    const media = torrent({
      hash: 'd'.repeat(40),
      state: 'downloading',
      progress: 0.3,
    })
    const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
      queuedTask({ state: TaskState.DOWNLOADING, infohash: 'c'.repeat(40) }),
    ])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([media])

    await pipeline.monitorDownloads()

    expect(tasks.get('task-1')).toMatchObject({
      state: TaskState.DOWNLOADING,
      infohash: media.hash,
      progress: 30,
    })
  })

  it('enqueues transcode for an auto-matched download', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-auto-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, prisma, tasks, qbittorrent, identify, jobs } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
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
      prisma.episode.findUnique.mockResolvedValue({ id: 'episode-1' })

      await pipeline.monitorDownloads()

      expect(identify.identify).toHaveBeenCalledWith(
        'video.mkv',
        expect.objectContaining({ animeId: undefined }),
      )
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.TRANSCODING,
        animeId: 'anime-1',
        episodeId: 'episode-1',
        matchConfidence: 0.85,
        needsReview: false,
      })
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

  it('applies the anime episode offset to a manual match', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-offset-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, prisma, tasks, qbittorrent, identify, catalog, jobs } =
        makeStatefulPipeline([queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash })])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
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
        episodeNumber: 24,
        confidence: 0.85,
        needsReview: false,
      })
      prisma.anime.findUnique.mockResolvedValue({
        titleCn: '冰之城墙 第二季',
        episodeOffset: -14,
        totalEpisodes: 13,
      })
      prisma.episode.findUnique.mockResolvedValue(null)
      catalog.ensureEpisode.mockResolvedValue({
        id: 'episode-10',
        number: 10,
        provisional: false,
      })

      await pipeline.monitorDownloads()

      expect(catalog.ensureEpisode).toHaveBeenCalledWith('anime-1', 10)
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.TRANSCODING,
        episodeId: 'episode-10',
        matchedEpisode: 10,
      })
      expect(jobs.enqueueTranscode).toHaveBeenCalledWith(
        'task-1',
        'episode-10',
        path.join(dir, 'video.mkv'),
      )
    } finally {
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('routes an out-of-range manual match to review without creating an episode', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-range-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, prisma, tasks, qbittorrent, identify, catalog, jobs } =
        makeStatefulPipeline([queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash })])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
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
        episodeNumber: 24,
        confidence: 0.85,
        needsReview: false,
      })
      prisma.anime.findUnique.mockResolvedValue({
        titleCn: '冰之城墙 第二季',
        episodeOffset: 0,
        totalEpisodes: 13,
      })

      await pipeline.monitorDownloads()

      expect(catalog.ensureEpisode).not.toHaveBeenCalled()
      expect(jobs.enqueueTranscode).not.toHaveBeenCalled()
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.NEEDS_REVIEW,
        needsReview: true,
      })
      expect(tasks.get('task-1')?.error).toContain('Episode 24 is outside 冰之城墙 第二季')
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
      const mediaName = path.join('Show', 'New Anime - 01.mkv')
      await mkdir(path.join(dir, 'Show'), { recursive: true })
      await writeFile(path.join(dir, mediaName), 'x')
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, tasks, qbittorrent, identify, catalog, jobs } = makeStatefulPipeline([
        queuedTask({ state: TaskState.DOWNLOADING, infohash: media.hash }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
      qbittorrent.getFiles.mockResolvedValue([
        {
          name: mediaName,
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
      catalog.resolveByTitle.mockResolvedValueOnce(null).mockResolvedValue({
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

      await pipeline.monitorDownloads()

      expect(catalog.resolveByTitle).toHaveBeenCalledWith(
        'New Anime',
        expect.objectContaining({ allowImport: true, year: null }),
      )
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.TRANSCODING,
        animeId: 'anime-2',
        episodeId: 'episode-9',
        matchConfidence: 0.85,
        needsReview: false,
      })
      expect(jobs.enqueueTranscode).toHaveBeenCalledWith(
        'task-1',
        'episode-9',
        path.join(dir, mediaName),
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
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, prisma, tasks, qbittorrent, identify, jobs } = makeStatefulPipeline([
        queuedTask({
          state: TaskState.DOWNLOADING,
          infohash: media.hash,
          matchSource: 'RSS_BOUND',
          animeId: 'anime-1',
          episodeId: 'episode-2',
        }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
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
      prisma.episode.findUnique.mockResolvedValue({
        id: 'episode-2',
        animeId: 'anime-1',
        number: 2,
      })

      await pipeline.monitorDownloads()

      expect(identify.identify).not.toHaveBeenCalled()
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.TRANSCODING,
        matchedEpisode: 2,
        matchConfidence: 1,
      })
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

  it('trusts a manual confirmation instead of re-identifying the file', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pipeline-manual-'))
    const previousRoot = process.env.DOWNLOAD_ROOT
    process.env.DOWNLOAD_ROOT = dir
    try {
      await writeFile(path.join(dir, 'video.mkv'), 'x')
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, prisma, tasks, qbittorrent, identify, jobs } = makeStatefulPipeline([
        queuedTask({
          state: TaskState.DOWNLOADING,
          infohash: media.hash,
          matchSource: 'MANUAL',
          animeId: 'anime-1',
          episodeId: 'episode-2',
        }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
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
      prisma.episode.findUnique.mockResolvedValue({
        id: 'episode-2',
        animeId: 'anime-1',
        number: 2,
      })

      await pipeline.monitorDownloads()

      expect(identify.identify).not.toHaveBeenCalled()
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.TRANSCODING,
        matchedEpisode: 2,
        matchConfidence: 1,
      })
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
      const media = torrent({
        state: 'uploading',
        progress: 1,
        completion_on: 1,
        eta: 0,
        save_path: dir,
      })
      const { pipeline, prisma, tasks, qbittorrent, identify, jobs } = makeStatefulPipeline([
        queuedTask({
          state: TaskState.DOWNLOADING,
          infohash: media.hash,
          needsReview: true,
          animeId: 'anime-1',
          episodeId: 'episode-1',
          savePath: '/downloads/old.mkv',
        }),
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.listTorrents.mockResolvedValue([media])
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
      prisma.episode.findUnique.mockResolvedValue({ id: 'episode-1' })

      await pipeline.monitorDownloads()

      expect(identify.identify).toHaveBeenCalledWith(
        'video.mkv',
        expect.objectContaining({ animeId: undefined }),
      )
      expect(tasks.get('task-1')).toMatchObject({
        state: TaskState.NEEDS_REVIEW,
        needsReview: true,
      })
      expect(jobs.enqueueTranscode).not.toHaveBeenCalled()
    } finally {
      if (previousRoot === undefined) delete process.env.DOWNLOAD_ROOT
      else process.env.DOWNLOAD_ROOT = previousRoot
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('discards a duplicate HTTP torrent and ignores its RSS item', async () => {
    const { pipeline, prisma, qbittorrent, jobs } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const newTask = queuedTask({
      id: 'new-task',
      title: 'New duplicate',
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
      animeId: 'anime-1',
      episodeId: 'episode-1',
      matchedEpisode: 1,
    })
    const existingTask = queuedTask({
      id: 'existing-task',
      title: 'Existing release',
      state: TaskState.READY,
      infohash: 'a'.repeat(40),
      animeId: 'anime-1',
      episodeId: 'episode-1',
    })
    prisma.downloadTask.findUnique.mockImplementation(
      async (args: { where?: { id?: string; infohash?: string } }) => {
        if (args.where?.id === 'new-task') return newTask
        if (args.where?.infohash === 'a'.repeat(40)) return existingTask
        return null
      },
    )
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })

    await pipeline.processAcquire('new-task')

    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(prisma.rssItem.updateMany).toHaveBeenCalledWith({
      where: { taskId: 'new-task' },
      data: {
        state: 'IGNORED',
        taskId: null,
        error: expect.stringContaining('existing-task'),
      },
    })
    expect(prisma.downloadTask.delete).toHaveBeenCalledWith({ where: { id: 'new-task' } })
    expect(prisma.downloadTask.updateMany).toHaveBeenCalledTimes(1)
    expect(jobs.enqueueAcquire).not.toHaveBeenCalled()
  })

  it.each([TaskState.FAILED, TaskState.QUEUED])(
    'reuses and requeues an unbound %s existing task on duplicate HTTP source',
    async (state) => {
      const { pipeline, prisma, qbittorrent, jobs } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      const newTask = queuedTask({
        id: 'new-task',
        magnet: null,
        sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
        animeId: 'anime-1',
        episodeId: 'episode-1',
        matchedEpisode: 1,
        title: 'New duplicate',
      })
      const existingTask = queuedTask({
        id: 'existing-task',
        title: 'Existing release',
        state,
        infohash: 'a'.repeat(40),
        animeId: null,
        episodeId: null,
      })
      prisma.downloadTask.findUnique.mockImplementation(
        async (args: { where?: { id?: string; infohash?: string } }) => {
          if (args.where?.id === 'new-task') return newTask
          if (args.where?.infohash === 'a'.repeat(40)) return existingTask
          return null
        },
      )
      qbittorrent.prepareTorrentSource.mockResolvedValue({
        kind: 'file',
        buffer: Buffer.from('torrent'),
        name: 'a.torrent',
        infohash: 'a'.repeat(40),
      })

      await pipeline.processAcquire('new-task')

      expect(prisma.downloadTask.update).toHaveBeenCalledWith({
        where: { id: 'existing-task' },
        data: expect.objectContaining({
          animeId: 'anime-1',
          episodeId: 'episode-1',
          matchedEpisode: 1,
          matchSource: 'RSS_BOUND',
          needsReview: false,
          error: null,
        }),
      })
      expect(jobs.clearTaskCancellation).toHaveBeenCalledWith('existing-task')
      expect(jobs.enqueueAcquire).toHaveBeenCalledWith('existing-task')
      expect(prisma.downloadTask.delete).toHaveBeenCalledWith({ where: { id: 'new-task' } })
      expect(prisma.rssItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { taskId: 'new-task' },
          data: expect.objectContaining({ state: 'IGNORED', taskId: null }),
        }),
      )
      expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    },
  )

  it('marks the new RSS item NEEDS_REVIEW when duplicate hash is bound to another anime', async () => {
    const { pipeline, prisma, qbittorrent, jobs } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const newTask = queuedTask({
      id: 'new-task',
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
      animeId: 'anime-1',
      episodeId: 'episode-1',
      title: 'New duplicate',
    })
    const existingTask = queuedTask({
      id: 'existing-task',
      title: 'Existing release',
      state: TaskState.READY,
      infohash: 'a'.repeat(40),
      animeId: 'other-anime',
      episodeId: 'other-episode',
    })
    prisma.downloadTask.findUnique.mockImplementation(
      async (args: { where?: { id?: string; infohash?: string } }) => {
        if (args.where?.id === 'new-task') return newTask
        if (args.where?.infohash === 'a'.repeat(40)) return existingTask
        return null
      },
    )
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })

    await pipeline.processAcquire('new-task')

    expect(prisma.rssItem.updateMany).toHaveBeenCalledWith({
      where: { taskId: 'new-task' },
      data: {
        state: 'NEEDS_REVIEW',
        taskId: null,
        error: expect.stringContaining('existing-task'),
      },
    })
    expect(prisma.downloadTask.delete).toHaveBeenCalledWith({ where: { id: 'new-task' } })
    expect(prisma.downloadTask.update).not.toHaveBeenCalled()
    expect(jobs.enqueueAcquire).not.toHaveBeenCalled()
    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
  })

  it('adopts an orphan qBittorrent torrent by hash without rewriting its tag', async () => {
    const orphan = torrent({
      hash: 'a'.repeat(40),
      state: 'downloading',
      progress: 0.2,
      tags: 'easybangumi:old-task',
    })
    const { pipeline, tasks, qbittorrent } = makeStatefulPipeline([
      queuedTask({
        id: 'new-task',
        magnet: null,
        sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
        infohash: null,
      }),
    ])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })
    qbittorrent.listTorrents.mockResolvedValue([orphan])

    await pipeline.processAcquire('new-task')

    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(tasks.get('new-task')).toMatchObject({
      state: TaskState.DOWNLOADING,
      infohash: 'a'.repeat(40),
      progress: 20,
    })
  })

  it('handles a P2002 reservation race by resolving the winning task as duplicate', async () => {
    const { pipeline, prisma, qbittorrent, jobs } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const newTask = queuedTask({
      id: 'new-task',
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
      animeId: 'anime-1',
      episodeId: 'episode-1',
      title: 'New duplicate',
    })
    const existingTask = queuedTask({
      id: 'existing-task',
      title: 'Existing release',
      state: TaskState.READY,
      infohash: 'a'.repeat(40),
      animeId: 'anime-1',
      episodeId: 'episode-1',
    })
    let hashLookups = 0
    prisma.downloadTask.findUnique.mockImplementation(
      async (args: { where?: { id?: string; infohash?: string } }) => {
        if (args.where?.id === 'new-task') return newTask
        if (args.where?.infohash === 'a'.repeat(40)) {
          hashLookups += 1
          return hashLookups === 1 ? null : existingTask
        }
        return null
      },
    )
    prisma.downloadTask.update.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })

    await pipeline.processAcquire('new-task')

    expect(prisma.downloadTask.update).toHaveBeenCalledWith({
      where: { id: 'new-task' },
      data: { infohash: 'a'.repeat(40) },
    })
    expect(prisma.downloadTask.delete).toHaveBeenCalledWith({ where: { id: 'new-task' } })
    expect(prisma.rssItem.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'IGNORED' }),
      }),
    )
    expect(jobs.enqueueAcquire).not.toHaveBeenCalled()
    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
  })

  it('handles a qB 409 duplicate fallback by adopting the existing qB torrent', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const newTask = queuedTask({
      id: 'new-task',
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
      animeId: 'anime-1',
      episodeId: 'episode-1',
      title: 'New duplicate',
    })
    const orphan = torrent({
      hash: 'a'.repeat(40),
      state: 'downloading',
      progress: 0.2,
      tags: 'easybangumi:old-task',
    })
    prisma.downloadTask.findUnique.mockImplementation(
      async (args: { where?: { id?: string; infohash?: string } }) => {
        if (args.where?.id === 'new-task') return newTask
        return null
      },
    )
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })
    qbittorrent.listTorrents
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([orphan])
    qbittorrent.addPreparedTorrent.mockRejectedValue(new DuplicateTorrentError('a'.repeat(40)))

    await pipeline.processAcquire('new-task')

    expect(qbittorrent.addPreparedTorrent).toHaveBeenCalled()
    expect(prisma.downloadTask.delete).not.toHaveBeenCalled()
    expect(prisma.rssItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: TaskState.DOWNLOADING,
          infohash: 'a'.repeat(40),
        }),
      }),
    )
    expect(prisma.downloadTask.updateMany).toHaveBeenCalledTimes(2)
  })

  it('backfills a partially bound existing failed task on duplicate HTTP source', async () => {
    const { pipeline, prisma, qbittorrent, jobs } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const newTask = queuedTask({
      id: 'new-task',
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
      animeId: 'anime-1',
      episodeId: 'episode-1',
      matchedEpisode: 1,
      title: 'New duplicate',
    })
    const existingTask = queuedTask({
      id: 'existing-task',
      title: 'Existing release',
      state: TaskState.FAILED,
      infohash: 'a'.repeat(40),
      animeId: 'anime-1',
      episodeId: null,
    })
    prisma.downloadTask.findUnique.mockImplementation(
      async (args: { where?: { id?: string; infohash?: string } }) => {
        if (args.where?.id === 'new-task') return newTask
        if (args.where?.infohash === 'a'.repeat(40)) return existingTask
        return null
      },
    )
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })

    await pipeline.processAcquire('new-task')

    expect(prisma.downloadTask.update).toHaveBeenCalledWith({
      where: { id: 'existing-task' },
      data: expect.objectContaining({
        animeId: 'anime-1',
        episodeId: 'episode-1',
        error: null,
      }),
    })
    expect(jobs.enqueueAcquire).toHaveBeenCalledWith('existing-task')
    expect(prisma.downloadTask.delete).toHaveBeenCalledWith({ where: { id: 'new-task' } })
  })

  it('rethrows a non-unique reservation error', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const task = queuedTask({
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
    })
    prisma.downloadTask.findUnique.mockResolvedValue(task)
    prisma.downloadTask.update.mockRejectedValue(new Error('database unavailable'))
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })

    await expect(pipeline.processAcquire('task-1')).rejects.toThrow('database unavailable')
    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(prisma.downloadTask.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'task-1' },
      data: expect.objectContaining({
        state: TaskState.FAILED,
        error: 'database unavailable',
      }),
    })
  })

  it('rethrows a P2002 reservation error when no other task owns the hash', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const task = queuedTask({
      magnet: null,
      sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
    })
    prisma.downloadTask.findUnique.mockResolvedValueOnce(task).mockResolvedValue(null)
    prisma.downloadTask.update.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    qbittorrent.prepareTorrentSource.mockResolvedValue({
      kind: 'file',
      buffer: Buffer.from('torrent'),
      name: 'a.torrent',
      infohash: 'a'.repeat(40),
    })

    await expect(pipeline.processAcquire('task-1')).rejects.toThrow(/Unique constraint failed/)
    expect(prisma.downloadTask.delete).not.toHaveBeenCalled()
    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
  })

  it('deletes the added torrent when cancellation arrives during acquisition', async () => {
    const { pipeline, prisma, qbittorrent, cancelledTaskIds } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())
    qbittorrent.addPreparedTorrent.mockImplementation(async () => {
      cancelledTaskIds.add('task-1')
      return { infohash: 'a'.repeat(40) }
    })
    qbittorrent.listTorrents
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([torrent({ hash: 'a'.repeat(40), tags: 'easybangumi:task-1' })])

    await pipeline.processAcquire('task-1')

    expect(qbittorrent.deleteTorrent).toHaveBeenCalledWith('a'.repeat(40), false)
  })

  it('still cleans duplicate task when requeueing the existing task fails', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const { pipeline, prisma, qbittorrent, jobs } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      const newTask = queuedTask({
        id: 'new-task',
        magnet: null,
        sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
        animeId: 'anime-1',
        episodeId: 'episode-1',
        title: 'New duplicate',
      })
      const existingTask = queuedTask({
        id: 'existing-task',
        title: 'Existing release',
        state: TaskState.FAILED,
        infohash: 'a'.repeat(40),
        animeId: 'anime-1',
        episodeId: 'episode-1',
      })
      prisma.downloadTask.findUnique.mockImplementation(
        async (args: { where?: { id?: string; infohash?: string } }) => {
          if (args.where?.id === 'new-task') return newTask
          if (args.where?.infohash === 'a'.repeat(40)) return existingTask
          return null
        },
      )
      jobs.enqueueAcquire.mockRejectedValue(new Error('queue unavailable'))
      qbittorrent.prepareTorrentSource.mockResolvedValue({
        kind: 'file',
        buffer: Buffer.from('torrent'),
        name: 'a.torrent',
        infohash: 'a'.repeat(40),
      })

      await pipeline.processAcquire('new-task')

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not requeue existing task'))
      expect(prisma.downloadTask.delete).toHaveBeenCalledWith({ where: { id: 'new-task' } })
      expect(prisma.rssItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'IGNORED' }),
        }),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('fails when the computed infohash differs from the stored task infohash', async () => {
    const { pipeline, prisma, qbittorrent } = makePipeline()
    qbittorrent.isEnabled.mockReturnValue(true)
    const task = queuedTask({ infohash: 'b'.repeat(40) })
    prisma.downloadTask.findUnique.mockResolvedValue(task)

    await pipeline.processAcquire('task-1')

    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(prisma.downloadTask.update).not.toHaveBeenCalled()
    expect(prisma.downloadTask.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'task-1' },
      data: expect.objectContaining({
        state: TaskState.FAILED,
        error: `Torrent source infohash changed from ${'b'.repeat(40)} to ${'a'.repeat(40)}`,
      }),
    })
  })

  it('falls back to the legacy add path when infohash parsing fails', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const { pipeline, prisma, qbittorrent } = makePipeline()
      qbittorrent.isEnabled.mockReturnValue(true)
      const task = queuedTask({
        magnet: null,
        sourceUrl: 'https://mikanani.me/Download/20261228/a.torrent',
      })
      prisma.downloadTask.findUnique.mockResolvedValue(task)
      qbittorrent.prepareTorrentSource.mockResolvedValue({
        kind: 'file',
        buffer: Buffer.from('torrent'),
        name: 'a.torrent',
        infohash: null,
        infohashError: 'Invalid torrent file: missing v1 pieces metadata',
      })
      qbittorrent.addPreparedTorrent.mockRejectedValue(
        new Error('qBittorrent request failed with status 409: Conflict'),
      )

      await expect(pipeline.processAcquire('task-1')).rejects.toThrow(/409/)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not compute infohash'))
      expect(qbittorrent.addPreparedTorrent).toHaveBeenCalled()
      expect(prisma.downloadTask.update).not.toHaveBeenCalled()
      expect(prisma.downloadTask.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'task-1' },
        data: expect.objectContaining({
          state: TaskState.FAILED,
          error: expect.stringContaining('409'),
        }),
      })
    } finally {
      warn.mockRestore()
    }
  })

  it('marks a task failed when qBittorrent is not configured', async () => {
    const { pipeline, prisma } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())

    await pipeline.processAcquire('task-1')

    expect(prisma.downloadTask.updateMany).toHaveBeenCalledWith({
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

  it('does not add a torrent after the task was cancelled', async () => {
    const { pipeline, prisma, qbittorrent, cancelledTaskIds } = makePipeline()
    prisma.downloadTask.findUnique.mockResolvedValue(queuedTask())
    qbittorrent.isEnabled.mockReturnValue(true)
    cancelledTaskIds.add('task-1')

    await pipeline.processAcquire('task-1')

    expect(qbittorrent.addPreparedTorrent).not.toHaveBeenCalled()
    expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
  })

  it('does not finalize a cancelled download', async () => {
    const { pipeline, qbittorrent, cancelledTaskIds, jobs } = makeStatefulPipeline([
      queuedTask({
        id: 'task-1',
        state: TaskState.DOWNLOADING,
        infohash: 'b'.repeat(40),
      }),
    ])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbittorrent.listTorrents.mockResolvedValue([
      torrent({ state: 'uploading', progress: 1, num_seeds: 1 }),
    ])
    cancelledTaskIds.add('task-1')

    await pipeline.monitorDownloads()

    expect(qbittorrent.getFiles).not.toHaveBeenCalled()
    expect(jobs.enqueueTranscode).not.toHaveBeenCalled()
  })

  it('skips lifecycle updates when the qBittorrent snapshot is stale', async () => {
    const { pipeline, qbSnapshot, prisma, qbittorrent } = makeStatefulPipeline([
      queuedTask({
        id: 'task-1',
        state: TaskState.DOWNLOADING,
        infohash: 'b'.repeat(40),
      }),
    ])
    qbittorrent.isEnabled.mockReturnValue(true)
    qbSnapshot.getSnapshot.mockResolvedValue({
      torrents: [],
      fetchedAt: Date.now(),
      stale: true,
      error: 'qBittorrent unavailable',
    })

    await pipeline.monitorDownloads()

    expect(prisma.downloadTask.updateMany).not.toHaveBeenCalled()
  })
})
