import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { HTTP_CODE_METADATA } from '@nestjs/common/constants'
import type { DownloadTask, RssFeed, TaskState } from '@prisma/client'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { JobsPort, RssSyncJobInfo } from '../jobs/contracts'
import type { PrismaService } from '../prisma/prisma.service'
import type { CatalogImportService } from '../catalog/catalog-import.service'
import { AcquisitionsController } from './acquisitions.controller'
import { AcquisitionsService, mapQbDownloadState } from './acquisitions.service'
import type { BatchTaskResultSet } from './batch-tasks'
import { parseMagnet } from './magnet'
import type { QbSnapshot, QbSnapshotService } from './qb-snapshot.service'
import type { QbittorrentService, QbittorrentTorrent } from './qbittorrent.client'
import {
  assertPublicHttpUrl,
  parseRssItems,
  readBodyWithLimit,
  resolvePublicHttpUrl,
  RssService,
  type FeedItem,
} from './rss.service'

const DATE = new Date('2026-01-01T00:00:00.000Z')

function makeTask(overrides: Partial<DownloadTask> = {}): DownloadTask {
  return {
    id: 'task-1',
    infohash: null,
    title: 'Test task',
    magnet: null,
    sourceUrl: null,
    animeId: null,
    episodeId: null,
    state: 'QUEUED',
    progress: 0,
    speedBps: null,
    etaSec: null,
    savePath: null,
    error: null,
    fileName: null,
    matchConfidence: null,
    matchedEpisode: null,
    needsReview: false,
    matchSource: null,
    createdAt: DATE,
    updatedAt: DATE,
    ...overrides,
  }
}

function makeTorrent(overrides: Partial<QbittorrentTorrent> = {}): QbittorrentTorrent {
  return {
    hash: 'a'.repeat(40),
    name: 'Test torrent',
    state: 'downloading',
    category: '',
    save_path: '/downloads',
    progress: 0.5,
    size: 1_000,
    downloaded: 500,
    uploaded: 0,
    dlspeed: 1_024,
    upspeed: 0,
    eta: 60,
    ratio: 0,
    num_seeds: 1,
    num_leechs: 1,
    added_on: 0,
    completion_on: 0,
    ...overrides,
  }
}

interface TaskWhere {
  id?: string
  infohash?: string
}

interface TaskWhereInput {
  state?: TaskState
  sourceUrl?: { in: string[] }
}

interface FakeRssItem {
  id: string
  taskId: string | null
  state: string
  error: string | null
}

function createHarness(initialTasks: DownloadTask[] = [], initialRssItems: FakeRssItem[] = []) {
  const tasks = initialTasks.map((task) => ({ ...task }))
  const rssItems = initialRssItems.map((item) => ({ ...item }))

  const findUnique = vi.fn(async (args: { where: TaskWhere }) => {
    const { id, infohash } = args.where
    return (
      tasks.find(
        (task) =>
          (id !== undefined && task.id === id) ||
          (infohash !== undefined && task.infohash === infohash),
      ) ?? null
    )
  })

  const create = vi.fn(async (args: { data: Partial<DownloadTask> }) => {
    const task = makeTask({
      id: `task-${tasks.length + 1}`,
      ...args.data,
    })
    tasks.push(task)
    return task
  })

  const update = vi.fn(async (args: { where: { id: string }; data: Partial<DownloadTask> }) => {
    const index = tasks.findIndex((task) => task.id === args.where.id)
    if (index === -1) throw new Error('Task not found')
    const updated = { ...tasks[index], ...args.data, updatedAt: new Date() }
    tasks[index] = updated
    return updated
  })

  const remove = vi.fn(async (args: { where: { id: string } }) => {
    const index = tasks.findIndex((task) => task.id === args.where.id)
    if (index === -1) throw new Error('Task not found')
    return tasks.splice(index, 1)[0]
  })

  const findMany = vi.fn(async (args: { where?: TaskWhereInput } = {}) => {
    let result = tasks
    const state = args.where?.state
    if (state) result = result.filter((task) => task.state === state)
    const sourceUrls = args.where?.sourceUrl?.in
    if (sourceUrls) {
      const allowed = new Set(sourceUrls)
      result = result.filter((task) => task.sourceUrl !== null && allowed.has(task.sourceUrl))
    }
    return result
  })

  const count = vi.fn(async () => tasks.length)

  const groupBy = vi.fn(async () => {
    const counts = new Map<TaskState, number>()
    for (const task of tasks) {
      counts.set(task.state, (counts.get(task.state) ?? 0) + 1)
    }
    return Array.from(counts, ([state, value]) => ({
      state,
      _count: { _all: value },
    }))
  })

  const prisma = {
    downloadTask: {
      findUnique,
      create,
      update,
      delete: remove,
      findMany,
      count,
      groupBy,
    },
    anime: {
      findUnique: vi.fn(
        async (): Promise<{
          id: string
          titleCn: string
          episodeOffset: number
          totalEpisodes: number | null
        } | null> => ({
          id: 'anime-1',
          titleCn: 'Test Anime',
          episodeOffset: 0,
          totalEpisodes: null,
        }),
      ),
      update: vi.fn(async () => ({})),
    },
    episode: {
      findUnique: vi.fn(async (): Promise<{ id: string; number: number } | null> => ({
        id: 'episode-1',
        number: 1,
      })),
    },
    rssItem: {
      findUnique: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => ({
        id: 'rss-1',
        ...args.data,
      })),
      updateMany: vi.fn(
        async (args: { where: { taskId?: string }; data: Record<string, unknown> }) => {
          const matched = args.where.taskId
            ? rssItems.filter((item) => item.taskId === args.where.taskId)
            : rssItems
          for (const item of matched) Object.assign(item, args.data)
          return { count: matched.length }
        },
      ),
      delete: vi.fn(async () => ({ id: 'rss-1' })),
    },
    rssFeed: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(async () => 0),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const taskSnapshot = tasks.map((task) => ({ ...task }))
      const rssSnapshot = rssItems.map((item) => ({ ...item }))
      try {
        return await callback(prisma)
      } catch (error) {
        tasks.splice(0, tasks.length, ...taskSnapshot)
        rssItems.splice(0, rssItems.length, ...rssSnapshot)
        throw error
      }
    }),
  }

  const enqueueAcquire = vi.fn(async (_taskId: string): Promise<void> => undefined)
  const enqueueRssSync = vi.fn(
    async (feedId?: string, limit?: number): Promise<string> =>
      `rss-sync-${feedId ?? 'all'}-${limit ?? 'all'}`,
  )
  const getRssSyncJob = vi.fn(async (_jobId: string): Promise<RssSyncJobInfo | null> => null)
  const cancelTask = vi.fn(async (): Promise<void> => undefined)
  const clearTaskCancellation = vi.fn(async (): Promise<void> => undefined)
  const isTaskCancelled = vi.fn(async (): Promise<boolean> => false)
  const getCancelledTaskIds = vi.fn(async (): Promise<Set<string>> => new Set())
  const jobs: JobsPort = {
    enqueueAcquire,
    enqueueTranscode: vi.fn(
      async (_taskId: string, _episodeId: string, _sourcePath: string): Promise<void> => undefined,
    ),
    enqueueRssSync,
    enqueueBangumiSync: vi.fn(async (_outboxId: number): Promise<void> => undefined),
    getRssSyncJob,
    cancelTask,
    clearTaskCancellation,
    isTaskCancelled,
    getCancelledTaskIds,
  }

  const catalog = {
    ensureEpisode: vi.fn(async () => ({
      id: 'episode-1',
      number: 1,
      provisional: false,
    })),
    addAliases: vi.fn(async () => undefined),
  } as unknown as CatalogImportService

  const qbittorrent = {
    isEnabled: vi.fn(() => false),
    listTorrents: vi.fn(async (): Promise<Array<{ hash: string; state: string }>> => []),
    getTorrent: vi.fn(),
    pauseTorrent: vi.fn(async (): Promise<void> => undefined),
    resumeTorrent: vi.fn(async (): Promise<void> => undefined),
    deleteTorrent: vi.fn(async (_hash: string): Promise<void> => undefined),
  }
  const qbSnapshot = {
    getSnapshot: vi.fn(async (): Promise<QbSnapshot> => ({
      torrents: [],
      fetchedAt: Date.now(),
      stale: false,
      error: null,
    })),
  }

  return {
    service: new AcquisitionsService(
      prisma as unknown as PrismaService,
      jobs,
      catalog,
      qbittorrent as unknown as QbittorrentService,
      qbSnapshot as unknown as QbSnapshotService,
    ),
    prisma,
    tasks,
    rssItems,
    enqueueAcquire,
    enqueueRssSync,
    getRssSyncJob,
    cancelTask,
    clearTaskCancellation,
    catalog,
    qbittorrent,
    qbSnapshot,
  }
}

const MAGNET = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Frieren+01'

describe('magnet helpers', () => {
  it('normalizes base32 infohashes to lowercase hex', () => {
    const parsed = parseMagnet('magnet:?xt=urn:btih:MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U')

    expect(parsed?.infohash).toBe('6162636465666768696a6b6c6d6e6f7071727374')
  })

  it('rejects links without a v1 btih infohash', () => {
    expect(parseMagnet('magnet:?xt=urn:btmh:1220abcd')).toBeNull()
    expect(parseMagnet('https://example.com/file.torrent')).toBeNull()
  })
})

describe('mapQbDownloadState', () => {
  it.each([
    ['downloading', 'downloading'],
    ['forcedDL', 'downloading'],
    ['queuedDL', 'queued'],
    ['stalledDL', 'stalled'],
    ['stoppedDL', 'paused'],
    ['pausedDL', 'paused'],
    ['stoppedUP', 'paused'],
    ['pausedUP', 'paused'],
    ['uploading', 'seeding'],
    ['forcedUP', 'seeding'],
    ['stalledUP', 'seeding'],
    ['queuedUP', 'seeding'],
    ['checkingDL', 'checking'],
    ['checkingUP', 'checking'],
    ['checkingResumeData', 'checking'],
    ['allocating', 'checking'],
    ['metaDL', 'checking'],
    ['error', 'error'],
    ['missingFiles', 'error'],
    ['unexpected', 'unknown'],
  ] as const)('maps %s to %s', (state, expected) => {
    expect(mapQbDownloadState(state)).toBe(expected)
  })

  it('returns null for no torrent state', () => {
    expect(mapQbDownloadState(null)).toBeNull()
  })
})

describe('AcquisitionsService', () => {
  describe('createMagnet', () => {
    it('creates a QUEUED task and enqueues acquisition', async () => {
      const { service, prisma, enqueueAcquire } = createHarness()

      const task = await service.createMagnet({ magnet: MAGNET })

      expect(task).toMatchObject({
        id: 'task-1',
        infohash: '0123456789abcdef0123456789abcdef01234567',
        title: 'Frieren 01',
        magnet: MAGNET,
        state: 'QUEUED',
      })
      expect(prisma.downloadTask.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          infohash: '0123456789abcdef0123456789abcdef01234567',
          state: 'QUEUED',
        }),
      })
      expect(enqueueAcquire).toHaveBeenCalledTimes(1)
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
    })

    it('prefers a provided title', async () => {
      const { service } = createHarness()

      const task = await service.createMagnet({ magnet: MAGNET, title: 'Custom Title' })

      expect(task.title).toBe('Custom Title')
    })

    it('rejects non-magnet input before touching the database', async () => {
      const { service, prisma, enqueueAcquire } = createHarness()

      await expect(
        service.createMagnet({ magnet: 'https://example.com/file.torrent' }),
      ).rejects.toBeInstanceOf(BadRequestException)

      expect(prisma.downloadTask.findUnique).not.toHaveBeenCalled()
      expect(prisma.downloadTask.create).not.toHaveBeenCalled()
      expect(enqueueAcquire).not.toHaveBeenCalled()
    })

    it('deduplicates by infohash and requeues an orphaned QUEUED task', async () => {
      const existing = makeTask({
        id: 'existing',
        infohash: '0123456789abcdef0123456789abcdef01234567',
        title: 'Existing',
        state: 'QUEUED',
      })
      const { service, prisma, enqueueAcquire } = createHarness([existing])

      const task = await service.createMagnet({ magnet: MAGNET, title: 'Duplicate' })

      expect(task.id).toBe('existing')
      expect(task.title).toBe('Existing')
      expect(prisma.downloadTask.create).not.toHaveBeenCalled()
      expect(enqueueAcquire).toHaveBeenCalledTimes(1)
      expect(enqueueAcquire).toHaveBeenCalledWith('existing')
    })

    it('does not enqueue an existing task that is already running or finished', async () => {
      const existing = makeTask({
        id: 'existing',
        infohash: '0123456789abcdef0123456789abcdef01234567',
        state: 'TRANSCODING',
      })
      const { service, enqueueAcquire } = createHarness([existing])

      await service.createMagnet({ magnet: MAGNET })

      expect(enqueueAcquire).not.toHaveBeenCalled()
    })
  })

  describe('retryTask', () => {
    it('requeues a failed task', async () => {
      const failed = makeTask({ state: 'FAILED', error: 'boom', progress: 42 })
      const { service, prisma, enqueueAcquire } = createHarness([failed])

      const updated = await service.retryTask('task-1')

      expect(updated).toMatchObject({
        state: 'QUEUED',
        error: null,
        progress: 0,
        needsReview: false,
      })
      expect(prisma.downloadTask.update).toHaveBeenCalledWith({
        where: { id: 'task-1' },
        data: expect.objectContaining({ state: 'QUEUED' }),
      })
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
    })

    it('reconciles a QUEUED task whose enqueue was lost', async () => {
      const queued = makeTask({ state: 'QUEUED', error: null })
      const { service, enqueueAcquire } = createHarness([queued])

      const updated = await service.retryTask('task-1')

      expect(updated.state).toBe('QUEUED')
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
    })

    it('keeps needsReview when retrying a review task', async () => {
      const review = makeTask({
        state: 'NEEDS_REVIEW',
        needsReview: true,
        animeId: 'anime-1',
        episodeId: 'episode-1',
        savePath: '/downloads/video.mkv',
      })
      const { service, enqueueAcquire } = createHarness([review])

      const updated = await service.retryTask('task-1')

      expect(updated.needsReview).toBe(true)
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
    })

    it('recovers a stuck TRANSCODING task', async () => {
      const stuck = makeTask({ state: 'TRANSCODING', error: null, progress: 100 })
      const { service, enqueueAcquire } = createHarness([stuck])

      const updated = await service.retryTask('task-1')

      expect(updated).toMatchObject({
        state: 'QUEUED',
        progress: 0,
        error: null,
      })
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
    })

    it('rejects retrying a task that is not failed or under review', async () => {
      const ready = makeTask({ state: 'READY' })
      const { service, enqueueAcquire } = createHarness([ready])

      await expect(service.retryTask('task-1')).rejects.toBeInstanceOf(ConflictException)
      expect(enqueueAcquire).not.toHaveBeenCalled()
    })
  })

  describe('task pause state', () => {
    const activeHash = 'a'.repeat(40)
    const pausedHash = 'b'.repeat(40)

    it('maps live qBittorrent states and progress for the task list', async () => {
      const active = makeTask({
        id: 'task-active',
        state: 'DOWNLOADING',
        infohash: activeHash,
      })
      const paused = makeTask({
        id: 'task-paused',
        state: 'DOWNLOADING',
        infohash: pausedHash,
      })
      const { service, qbSnapshot } = createHarness([active, paused])
      qbSnapshot.getSnapshot.mockResolvedValue({
        torrents: [
          makeTorrent({ hash: activeHash, state: 'downloading', progress: 0.42 }),
          makeTorrent({ hash: pausedHash, state: 'stoppedDL', progress: 0.73 }),
        ],
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      })

      const result = await service.listTasks({ page: 1, pageSize: 20 })

      expect(result.items.map((item) => [item.id, item.paused, item.downloadState])).toEqual([
        ['task-active', false, 'downloading'],
        ['task-paused', true, 'paused'],
      ])
      expect(result.items[0]).toMatchObject({ downloadProgress: 42 })
      expect(result.items[1]).toMatchObject({ downloadProgress: 73 })
    })

    it('aggregates the download summary across all tasks', async () => {
      const tasks = [
        makeTask({ id: 'down', state: 'DOWNLOADING', infohash: '1'.repeat(40) }),
        makeTask({ id: 'queue', state: 'DOWNLOADING', infohash: '2'.repeat(40) }),
        makeTask({ id: 'stall', state: 'DOWNLOADING', infohash: '3'.repeat(40) }),
        makeTask({ id: 'pause', state: 'DOWNLOADING', infohash: '4'.repeat(40) }),
        makeTask({ id: 'seed', state: 'SEEDING', infohash: '5'.repeat(40) }),
      ]
      const { service, qbSnapshot } = createHarness(tasks)
      qbSnapshot.getSnapshot.mockResolvedValue({
        torrents: [
          makeTorrent({
            hash: '1'.repeat(40),
            state: 'downloading',
            progress: 0.4,
            dlspeed: 2_048,
            eta: 90,
          }),
          makeTorrent({ hash: '2'.repeat(40), state: 'queuedDL', progress: 0, dlspeed: 0, eta: 0 }),
          makeTorrent({
            hash: '3'.repeat(40),
            state: 'stalledDL',
            progress: 0.2,
            dlspeed: 0,
            eta: 0,
          }),
          makeTorrent({
            hash: '4'.repeat(40),
            state: 'stoppedDL',
            progress: 0.8,
            dlspeed: 0,
            eta: 0,
          }),
          makeTorrent({
            hash: '5'.repeat(40),
            state: 'uploading',
            progress: 1,
            dlspeed: 0,
            eta: 0,
          }),
        ],
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      })

      const result = await service.listTasks({ page: 1, pageSize: 20 })

      expect(result.downloads).toMatchObject({
        total: 5,
        downloading: 1,
        queued: 1,
        stalled: 1,
        paused: 1,
        seeding: 1,
        stale: false,
      })
      expect(result.items[0]).toMatchObject({
        downloadState: 'downloading',
        downloadProgress: 40,
        downloadSpeedBps: 2048,
        downloadEtaSec: 90,
      })
    })

    it('accepts legacy paused states and maps seeding stops to paused', async () => {
      const task = makeTask({
        id: 'task-1',
        state: 'SEEDING',
        infohash: pausedHash,
      })
      const { service, qbSnapshot } = createHarness([task])
      qbSnapshot.getSnapshot.mockResolvedValue({
        torrents: [makeTorrent({ hash: pausedHash, state: 'pausedUP', progress: 1 })],
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      })

      await expect(service.getTask('task-1')).resolves.toMatchObject({
        id: 'task-1',
        paused: true,
        downloadState: 'paused',
        downloadProgress: 100,
      })
    })

    it('keeps pipeline stages out of the qB download overlay', async () => {
      const task = makeTask({
        id: 'task-1',
        state: 'TRANSCODING',
        infohash: pausedHash,
      })
      const { service, qbSnapshot } = createHarness([task])
      qbSnapshot.getSnapshot.mockResolvedValue({
        torrents: [makeTorrent({ hash: pausedHash, state: 'uploading', progress: 1 })],
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      })

      await expect(service.getTask('task-1')).resolves.toMatchObject({
        state: 'TRANSCODING',
        paused: false,
        downloadState: null,
        torrentState: null,
        downloadStale: false,
      })
    })

    it('reports stale download fields without qBittorrent', async () => {
      const task = makeTask({
        id: 'task-1',
        state: 'DOWNLOADING',
        infohash: pausedHash,
      })
      const { service, qbSnapshot } = createHarness([task])
      qbSnapshot.getSnapshot.mockResolvedValue({
        torrents: [],
        fetchedAt: Date.now(),
        stale: true,
        error: 'qBittorrent integration is disabled',
      })

      const result = await service.listTasks({ page: 1, pageSize: 20 })

      expect(result.items[0]).toMatchObject({
        paused: false,
        downloadState: null,
        downloadStale: true,
      })
      expect(result.downloads.stale).toBe(true)
    })

    it('keeps the list working when the qBittorrent snapshot fails', async () => {
      const task = makeTask({
        id: 'task-1',
        state: 'DOWNLOADING',
        infohash: pausedHash,
      })
      const { service, qbSnapshot } = createHarness([task])
      qbSnapshot.getSnapshot.mockResolvedValue({
        torrents: [],
        fetchedAt: Date.now(),
        stale: true,
        error: 'qBittorrent request failed with status 500',
      })

      const result = await service.listTasks({ page: 1, pageSize: 20 })

      expect(result.items).toHaveLength(1)
      expect(result.items[0]?.downloadStale).toBe(true)
      expect(result.downloads.stale).toBe(true)
    })
  })

  describe('pauseTask', () => {
    const hash = 'c'.repeat(40)

    it('pauses a downloading torrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue({ hash, state: 'downloading' })

      await expect(service.pauseTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: true,
      })
      expect(qbittorrent.getTorrent).toHaveBeenCalledWith(hash)
      expect(qbittorrent.pauseTorrent).toHaveBeenCalledWith(hash)
    })

    it('leaves an already stopped torrent paused', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue({ hash, state: 'stoppedDL' })

      await expect(service.pauseTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: true,
      })
      expect(qbittorrent.pauseTorrent).not.toHaveBeenCalled()
    })

    it('pauses a queued torrent without requiring the DB downloading state', async () => {
      const task = makeTask({ id: 'task-1', state: 'QUEUED', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue(makeTorrent({ hash, state: 'queuedDL' }))

      await expect(service.pauseTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: true,
      })
      expect(qbittorrent.pauseTorrent).toHaveBeenCalledWith(hash)
    })

    it('pauses a seeding torrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'SEEDING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue(makeTorrent({ hash, state: 'uploading' }))

      await expect(service.pauseTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: true,
      })
      expect(qbittorrent.pauseTorrent).toHaveBeenCalledWith(hash)
    })

    it('rejects a downloading task without an infohash', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: null })
      const { service, qbittorrent } = createHarness([task])

      await expect(service.pauseTask('task-1')).rejects.toBeInstanceOf(ConflictException)
      expect(qbittorrent.pauseTorrent).not.toHaveBeenCalled()
    })

    it('returns a conflict when qBittorrent no longer knows the torrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockRejectedValue(new NotFoundException('Torrent cccccccc not found'))

      await expect(service.pauseTask('task-1')).rejects.toBeInstanceOf(ConflictException)
      expect(qbittorrent.pauseTorrent).not.toHaveBeenCalled()
    })

    it('does not turn a qBittorrent outage into a conflict', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(false)
      qbittorrent.getTorrent.mockRejectedValue(
        new ServiceUnavailableException('qBittorrent integration is disabled'),
      )

      await expect(service.pauseTask('task-1')).rejects.toBeInstanceOf(ServiceUnavailableException)
    })
  })

  describe('resumeTask', () => {
    const hash = 'd'.repeat(40)

    it('resumes a stopped torrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue({ hash, state: 'stoppedDL' })

      await expect(service.resumeTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: false,
      })
      expect(qbittorrent.resumeTorrent).toHaveBeenCalledWith(hash)
    })

    it('is idempotent when the torrent is already running', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue({ hash, state: 'downloading' })

      await expect(service.resumeTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: false,
      })
      expect(qbittorrent.resumeTorrent).not.toHaveBeenCalled()
    })

    it('resumes a paused seeding torrent without a DB downloading state', async () => {
      const task = makeTask({ id: 'task-1', state: 'READY', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockResolvedValue(makeTorrent({ hash, state: 'stoppedUP' }))

      await expect(service.resumeTask('task-1')).resolves.toEqual({
        id: 'task-1',
        paused: false,
      })
      expect(qbittorrent.resumeTorrent).toHaveBeenCalledWith(hash)
    })

    it('returns a conflict when qBittorrent no longer knows the torrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.getTorrent.mockRejectedValue(new NotFoundException('Torrent dddddddd not found'))

      await expect(service.resumeTask('task-1')).rejects.toBeInstanceOf(ConflictException)
      expect(qbittorrent.resumeTorrent).not.toHaveBeenCalled()
    })
  })

  describe('deleteTask', () => {
    const hash = 'e'.repeat(40)

    it.each([
      'QUEUED',
      'SCRAPING',
      'DOWNLOADING',
      'IDENTIFYING',
      'TRANSCODING',
      'SEEDING',
      'READY',
      'FAILED',
      'NEEDS_REVIEW',
    ] as const)('deletes a %s task and removes its torrent', async (state) => {
      const task = makeTask({ id: 'task-1', state, infohash: hash })
      const { service, prisma, qbittorrent, cancelTask } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)

      await expect(service.deleteTask('task-1')).resolves.toEqual({
        id: 'task-1',
        deleted: true,
      })
      expect(cancelTask).toHaveBeenCalledWith('task-1')
      expect(qbittorrent.deleteTorrent).toHaveBeenCalledWith(hash, false)
      expect(prisma.downloadTask.delete).toHaveBeenCalledWith({
        where: { id: 'task-1' },
      })
    })

    it('marks linked RSS items ignored so the next sync does not recreate the task', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, prisma, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)

      await service.deleteTask('task-1')

      expect(prisma.rssItem.updateMany).toHaveBeenCalledWith({
        where: { taskId: 'task-1' },
        data: {
          state: 'IGNORED',
          taskId: null,
          error: 'Task deleted by admin',
        },
      })
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    })

    it('shows the queued task promoted by qBittorrent after deleting the active task', async () => {
      const active = makeTask({
        id: 'active',
        state: 'DOWNLOADING',
        infohash: '1'.repeat(40),
      })
      const queued = makeTask({
        id: 'queued',
        state: 'DOWNLOADING',
        infohash: '2'.repeat(40),
      })
      const torrents: QbittorrentTorrent[] = [
        makeTorrent({ hash: '1'.repeat(40), state: 'downloading', progress: 0.4 }),
        makeTorrent({ hash: '2'.repeat(40), state: 'queuedDL', progress: 0 }),
      ]
      const { service, qbSnapshot, qbittorrent } = createHarness([active, queued])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbSnapshot.getSnapshot.mockImplementation(async () => ({
        torrents: torrents.map((torrent) => ({ ...torrent })),
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      }))
      qbittorrent.deleteTorrent.mockImplementation(async (hash: string) => {
        const index = torrents.findIndex((torrent) => torrent.hash === hash)
        if (index !== -1) torrents.splice(index, 1)
        const promoted = torrents.find((torrent) => torrent.state === 'queuedDL')
        if (promoted) promoted.state = 'downloading'
      })

      await service.deleteTask('active')
      const result = await service.listTasks({ page: 1, pageSize: 20 })

      expect(result.items).toHaveLength(1)
      expect(result.items[0]).toMatchObject({
        id: 'queued',
        downloadState: 'downloading',
        downloadStale: false,
      })
      expect(result.downloads).toMatchObject({
        total: 1,
        downloading: 1,
        queued: 0,
      })
    })

    it('keeps the task when qBittorrent removal fails', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, prisma, qbittorrent, cancelTask, clearTaskCancellation } = createHarness([
        task,
      ])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.deleteTorrent.mockRejectedValue(
        new BadGatewayException('qBittorrent request failed with status 500'),
      )

      await expect(service.deleteTask('task-1')).rejects.toBeInstanceOf(BadGatewayException)
      expect(cancelTask).toHaveBeenCalledWith('task-1')
      expect(clearTaskCancellation).toHaveBeenCalledWith('task-1')
      expect(prisma.downloadTask.delete).not.toHaveBeenCalled()
    })

    it('deletes the task when qBittorrent no longer has the torrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hash })
      const { service, prisma, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.deleteTorrent.mockRejectedValue(
        new NotFoundException('Torrent eeeeeeee not found'),
      )

      await expect(service.deleteTask('task-1')).resolves.toEqual({
        id: 'task-1',
        deleted: true,
      })
      expect(prisma.downloadTask.delete).toHaveBeenCalledWith({
        where: { id: 'task-1' },
      })
    })

    it('skips torrent removal when the integration is disabled', async () => {
      const task = makeTask({ id: 'task-1', state: 'SEEDING', infohash: hash })
      const { service, prisma, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(false)

      await expect(service.deleteTask('task-1')).resolves.toEqual({
        id: 'task-1',
        deleted: true,
      })
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(prisma.downloadTask.delete).toHaveBeenCalledWith({
        where: { id: 'task-1' },
      })
    })

    it('deletes a task without an infohash without calling qBittorrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'QUEUED', infohash: null })
      const { service, prisma, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)

      await expect(service.deleteTask('task-1')).resolves.toEqual({
        id: 'task-1',
        deleted: true,
      })
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(prisma.downloadTask.delete).toHaveBeenCalledWith({
        where: { id: 'task-1' },
      })
    })
  })

  describe('batchTasks', () => {
    const hashes = {
      active: '1'.repeat(40),
      stopped: '2'.repeat(40),
      gone: '3'.repeat(40),
      failing: '4'.repeat(40),
      deleting: '5'.repeat(40),
    }

    it('pauses running torrents and reports stopped, missing, and torrent-less tasks', async () => {
      const active = makeTask({
        id: 'active',
        state: 'DOWNLOADING',
        infohash: hashes.active,
      })
      const stopped = makeTask({
        id: 'stopped',
        state: 'DOWNLOADING',
        infohash: hashes.stopped,
      })
      const gone = makeTask({ id: 'gone', state: 'DOWNLOADING', infohash: hashes.gone })
      const noHash = makeTask({ id: 'no-hash', state: 'DOWNLOADING', infohash: null })
      const { service, qbittorrent } = createHarness([active, stopped, gone, noHash])
      qbittorrent.getTorrent.mockImplementation(async (hash: string) => {
        if (hash === hashes.active) return makeTorrent({ hash, state: 'downloading' })
        if (hash === hashes.stopped) return makeTorrent({ hash, state: 'stoppedDL' })
        throw new NotFoundException(`Torrent ${hash.slice(0, 8)} not found`)
      })

      const result = await service.batchTasks({
        action: 'pause',
        ids: ['active', 'stopped', 'gone', 'no-hash', 'missing'],
      })

      expect(result).toMatchObject({ action: 'pause', requested: 5, succeeded: 2, failed: 3 })
      expect(result.results[0]).toMatchObject({ id: 'active', ok: true, paused: true })
      expect(result.results[0]?.alreadyDone).toBeUndefined()
      expect(result.results[1]).toMatchObject({
        id: 'stopped',
        ok: true,
        paused: true,
        alreadyDone: true,
      })
      expect(result.results[2]).toMatchObject({ id: 'gone', ok: false, code: 'NO_TORRENT' })
      expect(result.results[3]).toMatchObject({ id: 'no-hash', ok: false, code: 'NO_TORRENT' })
      expect(result.results[4]).toMatchObject({ id: 'missing', ok: false, code: 'NOT_FOUND' })
      expect(qbittorrent.pauseTorrent).toHaveBeenCalledTimes(1)
      expect(qbittorrent.pauseTorrent).toHaveBeenCalledWith(hashes.active)
    })

    it('resumes stopped torrents and skips running ones', async () => {
      const active = makeTask({
        id: 'active',
        state: 'DOWNLOADING',
        infohash: hashes.active,
      })
      const stopped = makeTask({
        id: 'stopped',
        state: 'SEEDING',
        infohash: hashes.stopped,
      })
      const { service, qbittorrent } = createHarness([active, stopped])
      qbittorrent.getTorrent.mockImplementation(async (hash: string) =>
        makeTorrent({
          hash,
          state: hash === hashes.active ? 'downloading' : 'stoppedUP',
        }),
      )

      const result = await service.batchTasks({
        action: 'resume',
        ids: ['active', 'stopped'],
      })

      expect(result.results[0]).toMatchObject({
        id: 'active',
        ok: true,
        paused: false,
        alreadyDone: true,
      })
      expect(result.results[1]).toMatchObject({ id: 'stopped', ok: true, paused: false })
      expect(result.results[1]?.alreadyDone).toBeUndefined()
      expect(qbittorrent.resumeTorrent).toHaveBeenCalledTimes(1)
      expect(qbittorrent.resumeTorrent).toHaveBeenCalledWith(hashes.stopped)
    })

    it('maps qBittorrent failures without leaking the underlying error', async () => {
      const task = makeTask({
        id: 'task-1',
        state: 'DOWNLOADING',
        infohash: hashes.failing,
      })
      const { service, qbittorrent } = createHarness([task])
      qbittorrent.getTorrent.mockRejectedValue(
        new BadGatewayException('qBittorrent request failed with status 500 at http://qbit:8080'),
      )

      const result = await service.batchTasks({ action: 'pause', ids: ['task-1'] })

      expect(result.results[0]).toMatchObject({
        id: 'task-1',
        ok: false,
        code: 'QB_FAILED',
        message: 'Could not update the torrent in qBittorrent',
      })
      expect(result.results[0]?.message).not.toContain('qbit')
    })

    it('starts a queued task by clearing cancellation and enqueuing acquire', async () => {
      const queued = makeTask({ id: 'queued', state: 'QUEUED' })
      const { service, enqueueAcquire, clearTaskCancellation } = createHarness([queued])

      const result = await service.batchTasks({ action: 'start', ids: ['queued'] })

      expect(result).toMatchObject({ action: 'start', requested: 1, succeeded: 1, failed: 0 })
      expect(result.results[0]).toMatchObject({
        id: 'queued',
        action: 'start',
        ok: true,
        state: 'QUEUED',
      })
      expect(result.results[0]?.alreadyDone).toBeUndefined()
      expect(clearTaskCancellation).toHaveBeenCalledWith('queued')
      expect(enqueueAcquire).toHaveBeenCalledWith('queued')
    })

    it.each(['SCRAPING', 'DOWNLOADING', 'IDENTIFYING', 'TRANSCODING', 'SEEDING', 'READY'] as const)(
      'treats a %s task as already started',
      async (state) => {
        const task = makeTask({ id: 'task-1', state })
        const { service, enqueueAcquire, clearTaskCancellation } = createHarness([task])

        const result = await service.batchTasks({ action: 'start', ids: ['task-1'] })

        expect(result.results[0]).toMatchObject({
          id: 'task-1',
          ok: true,
          state,
          alreadyDone: true,
        })
        expect(clearTaskCancellation).not.toHaveBeenCalled()
        expect(enqueueAcquire).not.toHaveBeenCalled()
      },
    )

    it('rejects starting a failed task', async () => {
      const failed = makeTask({ id: 'failed', state: 'FAILED' })
      const { service, enqueueAcquire } = createHarness([failed])

      const result = await service.batchTasks({ action: 'start', ids: ['failed'] })

      expect(result.results[0]).toMatchObject({
        id: 'failed',
        ok: false,
        code: 'INVALID_STATE',
      })
      expect(enqueueAcquire).not.toHaveBeenCalled()
    })

    it('retries failed and review tasks and repairs queued enqueues', async () => {
      const failed = makeTask({
        id: 'failed',
        state: 'FAILED',
        error: 'boom',
        progress: 42,
      })
      const review = makeTask({
        id: 'review',
        state: 'NEEDS_REVIEW',
        needsReview: true,
        error: 'review required',
        progress: 30,
      })
      const queued = makeTask({ id: 'queued', state: 'QUEUED' })
      const ready = makeTask({ id: 'ready', state: 'READY' })
      const { service, prisma, tasks, enqueueAcquire, clearTaskCancellation } = createHarness([
        failed,
        review,
        queued,
        ready,
      ])

      const result = await service.batchTasks({
        action: 'retry',
        ids: ['failed', 'review', 'queued', 'ready'],
      })

      expect(result).toMatchObject({ requested: 4, succeeded: 3, failed: 1 })
      expect(result.results[0]).toMatchObject({
        id: 'failed',
        ok: true,
        state: 'QUEUED',
      })
      expect(result.results[0]?.alreadyDone).toBeUndefined()
      expect(result.results[1]).toMatchObject({
        id: 'review',
        ok: true,
        state: 'QUEUED',
      })
      expect(result.results[2]).toMatchObject({
        id: 'queued',
        ok: true,
        state: 'QUEUED',
        alreadyDone: true,
      })
      expect(result.results[3]).toMatchObject({
        id: 'ready',
        ok: false,
        code: 'INVALID_STATE',
      })
      expect(prisma.downloadTask.update).toHaveBeenCalledTimes(2)
      expect(tasks.find((task) => task.id === 'failed')).toMatchObject({
        state: 'QUEUED',
        progress: 0,
        error: null,
      })
      expect(tasks.find((task) => task.id === 'review')).toMatchObject({
        state: 'QUEUED',
        progress: 0,
        error: null,
        needsReview: true,
      })
      expect(clearTaskCancellation).toHaveBeenCalledWith('failed')
      expect(clearTaskCancellation).toHaveBeenCalledWith('review')
      expect(clearTaskCancellation).toHaveBeenCalledWith('queued')
      expect(enqueueAcquire).toHaveBeenCalledWith('failed')
      expect(enqueueAcquire).toHaveBeenCalledWith('review')
      expect(enqueueAcquire).toHaveBeenCalledWith('queued')
      expect(enqueueAcquire).not.toHaveBeenCalledWith('ready')
    })

    it('deletes tasks through one transaction and marks RSS items ignored', async () => {
      const task = makeTask({ id: 'task-1', state: 'DOWNLOADING', infohash: hashes.deleting })
      const { service, prisma, tasks, rssItems, qbittorrent, cancelTask } = createHarness(
        [task],
        [{ id: 'rss-1', taskId: 'task-1', state: 'TASK_CREATED', error: null }],
      )
      qbittorrent.isEnabled.mockReturnValue(true)

      const result = await service.batchTasks({ action: 'delete', ids: ['task-1'] })

      expect(result.results[0]).toMatchObject({
        id: 'task-1',
        action: 'delete',
        ok: true,
        deleted: true,
      })
      expect(cancelTask).toHaveBeenCalledWith('task-1')
      expect(qbittorrent.deleteTorrent).toHaveBeenCalledWith(hashes.deleting, false)
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
      expect(rssItems[0]).toMatchObject({
        state: 'IGNORED',
        taskId: null,
        error: 'Task deleted by admin',
      })
      expect(tasks).toHaveLength(0)
    })

    it('reports a missing task as an idempotent delete', async () => {
      const { service, prisma, qbittorrent } = createHarness([])

      const result = await service.batchTasks({ action: 'delete', ids: ['missing'] })

      expect(result.results[0]).toMatchObject({
        id: 'missing',
        ok: true,
        deleted: true,
        alreadyDone: true,
      })
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('keeps a task when qBittorrent deletion fails and clears its cancellation', async () => {
      const task = makeTask({
        id: 'task-1',
        state: 'DOWNLOADING',
        infohash: hashes.failing,
      })
      const { service, prisma, tasks, rssItems, qbittorrent, clearTaskCancellation } =
        createHarness(
          [task],
          [{ id: 'rss-1', taskId: 'task-1', state: 'TASK_CREATED', error: null }],
        )
      qbittorrent.isEnabled.mockReturnValue(true)
      qbittorrent.deleteTorrent.mockRejectedValue(
        new BadGatewayException('qBittorrent request failed with status 500'),
      )

      const result = await service.batchTasks({ action: 'delete', ids: ['task-1'] })

      expect(result.results[0]).toMatchObject({
        id: 'task-1',
        ok: false,
        code: 'QB_FAILED',
        message: 'Could not remove the torrent from qBittorrent',
      })
      expect(tasks).toHaveLength(1)
      expect(rssItems[0]).toMatchObject({ state: 'TASK_CREATED', taskId: 'task-1' })
      expect(clearTaskCancellation).toHaveBeenCalledWith('task-1')
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('deletes a task without a torrent without calling qBittorrent', async () => {
      const task = makeTask({ id: 'task-1', state: 'QUEUED', infohash: null })
      const { service, tasks, qbittorrent } = createHarness([task])
      qbittorrent.isEnabled.mockReturnValue(true)

      const result = await service.batchTasks({ action: 'delete', ids: ['task-1'] })

      expect(result.results[0]).toMatchObject({ id: 'task-1', ok: true, deleted: true })
      expect(qbittorrent.deleteTorrent).not.toHaveBeenCalled()
      expect(tasks).toHaveLength(0)
    })

    it('rolls back the RSS update when the task delete fails', async () => {
      const task = makeTask({ id: 'task-1', state: 'READY', infohash: hashes.deleting })
      const { service, prisma, tasks, rssItems, qbittorrent } = createHarness(
        [task],
        [{ id: 'rss-1', taskId: 'task-1', state: 'TASK_CREATED', error: null }],
      )
      qbittorrent.isEnabled.mockReturnValue(true)
      prisma.downloadTask.delete.mockRejectedValueOnce(new Error('database write failed'))

      const result = await service.batchTasks({ action: 'delete', ids: ['task-1'] })

      expect(result.results[0]).toMatchObject({
        id: 'task-1',
        ok: false,
        code: 'INTERNAL',
      })
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
      expect(tasks).toHaveLength(1)
      expect(rssItems[0]).toMatchObject({ state: 'TASK_CREATED', taskId: 'task-1' })
    })

    it('returns partial results and preserves request order', async () => {
      const slow = makeTask({
        id: 'slow',
        state: 'DOWNLOADING',
        infohash: hashes.active,
      })
      const failing = makeTask({
        id: 'failing',
        state: 'DOWNLOADING',
        infohash: hashes.failing,
      })
      const missing = makeTask({ id: 'missing-task', state: 'DOWNLOADING', infohash: null })
      const { service, qbittorrent } = createHarness([slow, failing, missing])
      qbittorrent.getTorrent.mockImplementation(async (hash: string) => {
        if (hash === hashes.active) {
          await new Promise((resolve) => setTimeout(resolve, 20))
          return makeTorrent({ hash, state: 'downloading' })
        }
        throw new ServiceUnavailableException('qBittorrent integration is disabled')
      })

      const result = await service.batchTasks({
        action: 'pause',
        ids: ['slow', 'failing', 'missing-task'],
      })

      expect(result).toMatchObject({ requested: 3, succeeded: 1, failed: 2 })
      expect(result.results.map((item) => item.id)).toEqual(['slow', 'failing', 'missing-task'])
      expect(result.results[0]).toMatchObject({ ok: true, paused: true })
      expect(result.results[1]).toMatchObject({ ok: false, code: 'QB_FAILED' })
      expect(result.results[2]).toMatchObject({ ok: false, code: 'NO_TORRENT' })
    })

    it('processes at most three items concurrently', async () => {
      const tasks = Array.from({ length: 9 }, (_, index) =>
        makeTask({
          id: `task-${index}`,
          state: 'DOWNLOADING',
          infohash: `${index}`.repeat(40).slice(0, 40),
        }),
      )
      const { service, qbittorrent } = createHarness(tasks)
      let active = 0
      let peak = 0
      const releases: Array<() => void> = []
      let signalThree!: () => void
      const threeInFlight = new Promise<void>((resolve) => {
        signalThree = resolve
      })
      qbittorrent.getTorrent.mockImplementation(async () => {
        active += 1
        peak = Math.max(peak, active)
        if (active === 3) signalThree()
        await new Promise<void>((resolve) => {
          releases.push(() => {
            active -= 1
            resolve()
          })
        })
        return makeTorrent({ state: 'downloading' })
      })

      const batch = service.batchTasks({ action: 'pause', ids: tasks.map((task) => task.id) })
      await threeInFlight
      expect(peak).toBe(3)

      const drain = setInterval(() => {
        for (const release of releases.splice(0)) release()
      }, 0)
      const result = await batch
      clearInterval(drain)

      expect(result).toMatchObject({ requested: 9, succeeded: 9, failed: 0 })
      expect(peak).toBe(3)
    })

    it('turns an unexpected item error into INTERNAL without rejecting the batch', async () => {
      const task = makeTask({ id: 'task-1', state: 'QUEUED' })
      const { service, prisma } = createHarness([task])
      prisma.downloadTask.findUnique.mockRejectedValueOnce(new Error('database unavailable'))

      await expect(service.batchTasks({ action: 'start', ids: ['task-1'] })).resolves.toMatchObject(
        {
          requested: 1,
          succeeded: 0,
          failed: 1,
          results: [{ id: 'task-1', action: 'start', ok: false, code: 'INTERNAL' }],
        },
      )
    })
  })

  describe('confirmMatch', () => {
    it('binds the selected anime and episode and resumes identification', async () => {
      const review = makeTask({
        state: 'NEEDS_REVIEW',
        needsReview: true,
        fileName: '[Group] Test Anime - 01.mkv',
      })
      const { service, prisma, enqueueAcquire } = createHarness([review])

      const updated = await service.confirmMatch('task-1', {
        animeId: 'anime-1',
        episodeNumber: 1,
      })

      expect(updated).toMatchObject({
        animeId: 'anime-1',
        episodeId: 'episode-1',
        matchedEpisode: 1,
        matchConfidence: 1,
        needsReview: false,
        state: 'IDENTIFYING',
      })
      expect(prisma.episode.findUnique).toHaveBeenCalledWith({
        where: { animeId_number: { animeId: 'anime-1', number: 1 } },
        select: { id: true, number: true },
      })
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
    })

    it('creates a missing episode for a manual confirmation', async () => {
      const review = makeTask({ state: 'NEEDS_REVIEW' })
      const { service, prisma, catalog } = createHarness([review])
      prisma.episode.findUnique.mockResolvedValueOnce(null)
      vi.mocked(catalog.ensureEpisode).mockResolvedValueOnce({
        id: 'episode-99',
        number: 99,
        provisional: true,
      })

      const updated = await service.confirmMatch('task-1', {
        animeId: 'anime-1',
        episodeNumber: 99,
      })

      expect(catalog.ensureEpisode).toHaveBeenCalledWith('anime-1', 99)
      expect(updated).toMatchObject({
        animeId: 'anime-1',
        episodeId: 'episode-99',
        matchedEpisode: 99,
        state: 'IDENTIFYING',
      })
    })

    it('rejects a manual confirmation outside the season range', async () => {
      const review = makeTask({ state: 'NEEDS_REVIEW' })
      const { service, prisma, catalog } = createHarness([review])
      prisma.anime.findUnique.mockResolvedValueOnce({
        id: 'anime-1',
        titleCn: '冰之城墙 第二季',
        episodeOffset: -14,
        totalEpisodes: 13,
      })

      await expect(
        service.confirmMatch('task-1', { animeId: 'anime-1', episodeNumber: 24 }),
      ).rejects.toThrow(/Episode 24 is outside 冰之城墙 第二季/)
      expect(catalog.ensureEpisode).not.toHaveBeenCalled()
    })
  })

  describe('feeds', () => {
    it('rejects private feed addresses', async () => {
      const { service, prisma } = createHarness()

      await expect(
        service.createFeed({
          name: 'Local',
          url: 'http://127.0.0.1/feed.xml',
          kind: 'AGGREGATE',
          autoImport: true,
          episodeOffset: 0,
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      await expect(
        service.createFeed({
          name: 'Local',
          url: 'http://localhost/feed.xml',
          kind: 'AGGREGATE',
          autoImport: true,
          episodeOffset: 0,
        }),
      ).rejects.toBeInstanceOf(BadRequestException)

      expect(prisma.rssFeed.create).not.toHaveBeenCalled()
    })

    it('enqueues a sync job instead of running it in the request', async () => {
      const { service, prisma, enqueueRssSync, getRssSyncJob } = createHarness()
      prisma.rssFeed.findUnique.mockResolvedValueOnce({ id: 'feed-1' })

      const result = await service.syncFeed('feed-1', 10)

      expect(getRssSyncJob).toHaveBeenCalledWith('rss-sync-feed-1-10')
      expect(enqueueRssSync).toHaveBeenCalledWith('feed-1', 10)
      expect(result).toEqual({ jobId: 'rss-sync-feed-1-10', status: 'queued' })
    })

    it('reports an existing active job without re-queueing it', async () => {
      const { service, enqueueRssSync, getRssSyncJob } = createHarness()
      getRssSyncJob.mockResolvedValue({ id: 'rss-sync-all-all', state: 'active' })

      const result = await service.syncFeed()

      expect(result).toEqual({ jobId: 'rss-sync-all-all', status: 'existing' })
      expect(enqueueRssSync).toHaveBeenCalledWith(undefined, undefined)
    })

    it('binds a review item to an anime and queues a task', async () => {
      const { service, prisma, enqueueAcquire, catalog } = createHarness()
      prisma.rssItem.findUnique.mockResolvedValueOnce({
        id: 'rss-1',
        title: 'Release',
        enclosureUrl: 'https://example.com/release.torrent',
        episode: 9,
        state: 'NEEDS_REVIEW',
      })
      prisma.rssItem.update.mockResolvedValueOnce({ id: 'rss-1' })

      const result = await service.bindRssItem('rss-1', {
        animeId: 'anime-1',
        episodeNumber: 9,
      })

      expect(catalog.ensureEpisode).toHaveBeenCalledWith('anime-1', 9)
      expect(prisma.downloadTask.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          animeId: 'anime-1',
          episodeId: 'episode-1',
          matchedEpisode: 9,
          matchSource: 'RSS_BOUND',
          sourceUrl: 'https://example.com/release.torrent',
        }),
      })
      expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
      expect(result.task.id).toBe('task-1')
      expect(prisma.rssItem.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: 'TASK_CREATED',
            animeId: 'anime-1',
            episodeId: 'episode-1',
            taskId: 'task-1',
          }),
        }),
      )
    })

    it('remembers the episode offset when binding an absolute-numbered review item', async () => {
      const { service, prisma, catalog } = createHarness()
      prisma.rssItem.findUnique.mockResolvedValueOnce({
        id: 'rss-1',
        title: '[Test] Koori no Jouheki - 24 [1080p].mkv',
        enclosureUrl: 'https://example.com/koori-24.torrent',
        episode: 24,
        parsedTitle: 'Koori no Jouheki',
        state: 'NEEDS_REVIEW',
      })
      prisma.rssItem.update.mockResolvedValueOnce({ id: 'rss-1' })

      await service.bindRssItem('rss-1', {
        animeId: 'anime-1',
        episodeNumber: 10,
        rememberOffset: true,
      })

      expect(prisma.anime.update).toHaveBeenCalledWith({
        where: { id: 'anime-1' },
        data: { episodeOffset: -14 },
      })
      expect(catalog.addAliases).toHaveBeenCalledWith(
        'anime-1',
        expect.arrayContaining(['Koori no Jouheki']),
        'RSS',
      )
      expect(catalog.ensureEpisode).toHaveBeenCalledWith('anime-1', 10)
    })

    it('applies the remembered anime offset when the bind omits the episode', async () => {
      const { service, prisma, catalog } = createHarness()
      prisma.anime.findUnique.mockResolvedValueOnce({
        id: 'anime-1',
        titleCn: '冰之城墙 第二季',
        episodeOffset: -14,
        totalEpisodes: 13,
      })
      prisma.rssItem.findUnique.mockResolvedValueOnce({
        id: 'rss-1',
        title: 'Release',
        enclosureUrl: 'https://example.com/release.torrent',
        episode: 24,
        state: 'NEEDS_REVIEW',
      })
      prisma.rssItem.update.mockResolvedValueOnce({ id: 'rss-1' })

      await service.bindRssItem('rss-1', { animeId: 'anime-1' })

      expect(catalog.ensureEpisode).toHaveBeenCalledWith('anime-1', 10)
    })

    it('stores a fractional offset without truncating it', async () => {
      const { service, prisma } = createHarness()
      prisma.rssItem.findUnique.mockResolvedValueOnce({
        id: 'rss-1',
        title: '[Test] Koori no Jouheki - 24.5 [1080p].mkv',
        enclosureUrl: 'https://example.com/koori-24-5.torrent',
        episode: 24.5,
        state: 'NEEDS_REVIEW',
      })
      prisma.rssItem.update.mockResolvedValueOnce({ id: 'rss-1' })

      await service.bindRssItem('rss-1', {
        animeId: 'anime-1',
        episodeNumber: 12,
        rememberOffset: true,
      })

      expect(prisma.anime.update).toHaveBeenCalledWith({
        where: { id: 'anime-1' },
        data: { episodeOffset: -12.5 },
      })
    })

    it('rejects remembering a positive offset', async () => {
      const { service, prisma, catalog } = createHarness()
      prisma.rssItem.findUnique.mockResolvedValueOnce({
        id: 'rss-1',
        title: 'Release',
        enclosureUrl: 'https://example.com/release.torrent',
        episode: 10,
        state: 'NEEDS_REVIEW',
      })

      await expect(
        service.bindRssItem('rss-1', {
          animeId: 'anime-1',
          episodeNumber: 24,
          rememberOffset: true,
        }),
      ).rejects.toBeInstanceOf(BadRequestException)

      expect(prisma.anime.update).not.toHaveBeenCalled()
      expect(catalog.ensureEpisode).not.toHaveBeenCalled()
    })

    it('honours the feed offset when the bind omits the episode', async () => {
      const { service, prisma, catalog } = createHarness()
      prisma.rssFeed.findUnique.mockResolvedValueOnce({ episodeOffset: -48 })
      prisma.rssItem.findUnique.mockResolvedValueOnce({
        id: 'rss-1',
        feedId: 'feed-1',
        title: 'Release',
        enclosureUrl: 'https://example.com/release.torrent',
        episode: 56,
        state: 'NEEDS_REVIEW',
      })
      prisma.rssItem.update.mockResolvedValueOnce({ id: 'rss-1' })

      await service.bindRssItem('rss-1', { animeId: 'anime-1' })

      expect(catalog.ensureEpisode).toHaveBeenCalledWith('anime-1', 8)
    })

    it('reports a completed job as a fresh queued sync', async () => {
      const { service, getRssSyncJob } = createHarness()
      getRssSyncJob.mockResolvedValue({
        id: 'rss-sync-all-all',
        state: 'completed',
        result: { feeds: [], created: 0, skipped: 0, review: 0, failed: 0 },
      })

      await expect(service.syncFeed()).resolves.toEqual({
        jobId: 'rss-sync-all-all',
        status: 'queued',
      })
    })

    it('returns a job and rejects an unknown job id', async () => {
      const info: RssSyncJobInfo = {
        id: 'rss-sync-feed-1-10',
        state: 'completed',
        result: { feeds: [], created: 1, skipped: 0, review: 0, failed: 0 },
      }
      const { service, getRssSyncJob } = createHarness()
      getRssSyncJob.mockResolvedValueOnce(info)

      await expect(service.getRssSyncJob(info.id)).resolves.toEqual(info)

      getRssSyncJob.mockResolvedValueOnce(null)
      await expect(service.getRssSyncJob('rss-sync-missing-all')).rejects.toBeInstanceOf(
        NotFoundException,
      )
    })
  })

  describe('stats', () => {
    it('counts tasks by state', async () => {
      const { service } = createHarness([
        makeTask({ id: 'a', state: 'QUEUED' }),
        makeTask({ id: 'b', state: 'READY' }),
        makeTask({ id: 'c', state: 'READY' }),
      ])

      const stats = await service.stats()

      expect(stats.total).toBe(3)
      expect(stats.byState.QUEUED).toBe(1)
      expect(stats.byState.READY).toBe(2)
      expect(stats.byState.FAILED).toBe(0)
    })
  })
})

describe('AcquisitionsController RSS sync', () => {
  it('returns 202 and the queued job shape', async () => {
    const result = { jobId: 'rss-sync-all-all', status: 'queued' as const }
    const syncFeed = vi.fn(async () => result)
    const controller = new AcquisitionsController({
      syncFeed,
    } as unknown as AcquisitionsService)

    await expect(controller.syncFeed({})).resolves.toEqual(result)
    expect(syncFeed).toHaveBeenCalledWith(undefined, undefined)
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, AcquisitionsController.prototype.syncFeed)).toBe(
      202,
    )
  })

  it('delegates job inspection to the service', async () => {
    const info: RssSyncJobInfo = {
      id: 'rss-sync-all-all',
      state: 'completed',
      result: { feeds: [], created: 1, skipped: 0, review: 0, failed: 0 },
    }
    const getRssSyncJob = vi.fn(async () => info)
    const controller = new AcquisitionsController({
      getRssSyncJob,
    } as unknown as AcquisitionsService)

    await expect(controller.getRssSyncJob({ id: 'rss-sync-all-all' })).resolves.toEqual(info)
    expect(getRssSyncJob).toHaveBeenCalledWith('rss-sync-all-all')
  })
})

describe('AcquisitionsController task controls', () => {
  it.each([
    ['pauseTask', { id: 'task-1', paused: true }],
    ['resumeTask', { id: 'task-1', paused: false }],
  ] as const)('delegates %s with HTTP 200', async (method, result) => {
    const handler = vi.fn(async () => result)
    const controller = new AcquisitionsController({
      [method]: handler,
    } as unknown as AcquisitionsService)

    await expect(controller[method]({ id: 'task-1' })).resolves.toEqual(result)
    expect(handler).toHaveBeenCalledWith('task-1')
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, AcquisitionsController.prototype[method])).toBe(
      200,
    )
  })
})

describe('AcquisitionsController batch tasks', () => {
  it('delegates the batch request with HTTP 200', async () => {
    const result: BatchTaskResultSet = {
      action: 'delete',
      requested: 1,
      succeeded: 1,
      failed: 0,
      results: [{ id: 'task-1', action: 'delete', ok: true, deleted: true }],
    }
    const batchTasks = vi.fn(async () => result)
    const controller = new AcquisitionsController({
      batchTasks,
    } as unknown as AcquisitionsService)

    await expect(controller.batchTasks({ action: 'delete', ids: ['task-1'] })).resolves.toEqual(
      result,
    )
    expect(batchTasks).toHaveBeenCalledWith({ action: 'delete', ids: ['task-1'] })
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, AcquisitionsController.prototype.batchTasks),
    ).toBe(200)
  })
})

describe('assertPublicHttpUrl', () => {
  it('rejects non-http schemes, embedded credentials and local/private hosts', () => {
    const unsafe = [
      'ftp://example.com/feed',
      'https://user:pass@example.com/feed',
      'http://localhost/feed',
      'http://127.0.0.1/feed',
      'http://0/feed',
      'http://0x7f000001/feed',
      'http://0177.0.0.1/feed',
      'http://2130706433/feed',
      'http://127.1/feed',
      'http://10.1.2.3/feed',
      'http://172.20.0.1/feed',
      'http://192.168.1.1/feed',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/feed',
      'http://[::1]/feed',
      'http://[0:0:0:0:0:0:0:1]/feed',
      'http://[::ffff:127.0.0.1]/feed',
      'http://[::7f00:1]/feed',
      'http://[::127.0.0.1]/feed',
      'http://[64:ff9b::7f00:1]/feed',
      'http://[fc00::1]/feed',
      'http://metadata.google.internal/feed',
    ]

    for (const value of unsafe) {
      expect(() => assertPublicHttpUrl(value), value).toThrow(BadRequestException)
    }
  })

  it('accepts public http and https URLs', () => {
    expect(assertPublicHttpUrl('https://mikanani.me/RSS/MyBangumi').hostname).toBe('mikanani.me')
    expect(assertPublicHttpUrl('http://8.8.8.8/feed.xml').hostname).toBe('8.8.8.8')
  })
})

describe('resolvePublicHttpUrl', () => {
  it('rejects a hostname that resolves to a private address', async () => {
    const resolver = vi.fn(async () => [{ address: '10.0.0.8', family: 4 }])

    await expect(
      resolvePublicHttpUrl('https://feeds.example.com/rss.xml', 'RSS feed URL', resolver),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(resolver).toHaveBeenCalledWith('feeds.example.com')
  })

  it('rejects a hostname when any resolved address is private', async () => {
    const resolver = vi.fn(async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ])

    await expect(
      resolvePublicHttpUrl('https://feeds.example.com/rss.xml', 'RSS feed URL', resolver),
    ).rejects.toBeInstanceOf(BadRequestException)
  })

  it('accepts a hostname with only public addresses', async () => {
    const resolver = vi.fn(async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '2001:4860:4860::8888', family: 6 },
    ])

    const resolved = await resolvePublicHttpUrl(
      'https://feeds.example.com/rss.xml',
      'RSS feed URL',
      resolver,
    )

    expect(resolved.addresses).toEqual([
      { address: '8.8.8.8', family: 4 },
      { address: '2001:4860:4860::8888', family: 6 },
    ])
  })

  it('does not resolve literal IP addresses again', async () => {
    const resolver = vi.fn(async () => [{ address: '10.0.0.8', family: 4 }])

    const resolved = await resolvePublicHttpUrl('http://8.8.8.8/feed.xml', 'RSS feed URL', resolver)

    expect(resolved.addresses).toEqual([{ address: '8.8.8.8', family: 4 }])
    expect(resolver).not.toHaveBeenCalled()
  })
})

describe('readBodyWithLimit', () => {
  it('reads a streamed body within the cap', async () => {
    const body = Readable.from([Buffer.from('hello '), Buffer.from('world')])

    await expect(readBodyWithLimit(body, 11)).resolves.toBe('hello world')
  })

  it('rejects an oversized streamed body before buffering it all', async () => {
    const body = Readable.from([Buffer.from('12345678'), Buffer.from('abcdefgh')])

    await expect(readBodyWithLimit(body, 10)).rejects.toBeInstanceOf(BadGatewayException)
  })
})

describe('parseRssItems', () => {
  it('extracts RSS enclosures, guid and pubDate while filtering private URLs', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <title>Mikan feed</title>
          <item>
            <title>[Group] Sousou no Frieren - 01</title>
            <enclosure url="https://example.com/frieren-01.torrent" type="application/x-bittorrent" length="123" />
            <guid isPermaLink="false">guid-1</guid>
            <pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate>
          </item>
          <item>
            <title>Evil</title>
            <enclosure url="http://127.0.0.1/evil.torrent" />
            <guid>guid-evil</guid>
          </item>
          <item>
            <title>Duplicate</title>
            <enclosure url="https://example.com/frieren-01.torrent" />
          </item>
        </channel>
      </rss>`

    expect(parseRssItems(xml)).toEqual([
      {
        title: '[Group] Sousou no Frieren - 01',
        enclosureUrl: 'https://example.com/frieren-01.torrent',
        guid: 'guid-1',
        pubDate: 'Mon, 01 Jan 2024 00:00:00 GMT',
      },
    ])
  })

  it('accepts a magnet enclosure URL', () => {
    const hash = '0123456789abcdef0123456789abcdef01234567'
    const xml = `<rss version="2.0"><channel><item>
      <title>Magnet release</title>
      <enclosure url="magnet:?xt=urn:btih:${hash}&amp;dn=Release" />
    </item></channel></rss>`

    const items = parseRssItems(xml)

    expect(items).toHaveLength(1)
    expect(items[0]?.enclosureUrl).toContain(`urn:btih:${hash}`)
  })

  it('extracts Atom enclosure links', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Atom feed</title>
        <entry>
          <title>Atom Item</title>
          <link rel="enclosure" type="application/x-bittorrent" href="https://example.com/atom.torrent" />
          <id>tag:example.com,2024:1</id>
          <updated>2024-01-01T00:00:00Z</updated>
        </entry>
      </feed>`

    expect(parseRssItems(xml)).toEqual([
      {
        title: 'Atom Item',
        enclosureUrl: 'https://example.com/atom.torrent',
        guid: 'tag:example.com,2024:1',
        pubDate: '2024-01-01T00:00:00Z',
      },
    ])
  })

  it('caps parsed items at 100', () => {
    const items = Array.from(
      { length: 105 },
      (_, index) =>
        `<item><title>Item ${index}</title><enclosure url="https://example.com/${index}.torrent" /></item>`,
    ).join('')
    const xml = `<rss version="2.0"><channel><title>Feed</title>${items}</channel></rss>`

    expect(parseRssItems(xml)).toHaveLength(100)
  })
})

class StubRssService extends RssService {
  constructor(
    prisma: PrismaService,
    jobs: JobsPort,
    catalog: CatalogImportService,
    private readonly items: FeedItem[],
  ) {
    super(prisma, jobs, catalog)
  }

  protected override async fetchFeedItems(_feedUrl: string): Promise<FeedItem[]> {
    return this.items
  }
}

function makeFeed(overrides: Partial<RssFeed> = {}): RssFeed {
  return {
    id: 'feed-1',
    name: 'Test feed',
    url: 'https://example.com/feed.xml',
    kind: 'AGGREGATE',
    animeId: null,
    autoImport: true,
    episodeOffset: 0,
    active: true,
    lastSyncAt: null,
    lastError: null,
    createdAt: DATE,
    updatedAt: DATE,
    ...overrides,
  }
}

function makeRssService(
  feed: RssFeed,
  items: FeedItem[],
  options: {
    resolve?: unknown
    existingItem?: unknown
    existingTask?: DownloadTask | null
    anime?: { titleCn: string; episodeOffset: number; totalEpisodes: number | null }
  } = {},
) {
  const createdTasks: DownloadTask[] = []
  const rssItemCreate = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    id: 'rss-1',
    ...args.data,
  }))
  const rssItemUpdate = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    id: 'rss-1',
    ...args.data,
  }))
  const prisma = {
    rssFeed: {
      findUnique: vi.fn(async () => feed),
      update: vi.fn(async () => feed),
    },
    rssItem: {
      findUnique: vi.fn(async () => options.existingItem ?? null),
      create: rssItemCreate,
      update: rssItemUpdate,
    },
    anime: {
      findUnique: vi.fn(
        async () =>
          options.anime ?? {
            titleCn: 'Test Anime',
            episodeOffset: 0,
            totalEpisodes: null,
          },
      ),
    },
    downloadTask: {
      findUnique: vi.fn(async () => options.existingTask ?? null),
      create: vi.fn(async (args: { data: Partial<DownloadTask> }) => {
        const task = makeTask({ id: `task-${createdTasks.length + 1}`, ...args.data })
        createdTasks.push(task)
        return task
      }),
      update: vi.fn(async (args: { where: { id: string }; data: Partial<DownloadTask> }) =>
        makeTask({ id: args.where.id, ...args.data }),
      ),
    },
  }
  const enqueueAcquire = vi.fn(async (_taskId: string): Promise<void> => undefined)
  const jobs: JobsPort = {
    enqueueAcquire,
    enqueueTranscode: vi.fn(
      async (_taskId: string, _episodeId: string, _sourcePath: string): Promise<void> => undefined,
    ),
    enqueueRssSync: vi.fn(async (_feedId?: string): Promise<string> => 'rss-sync-all-all'),
    enqueueBangumiSync: vi.fn(async (_outboxId: number): Promise<void> => undefined),
    getRssSyncJob: vi.fn(async (_jobId: string): Promise<RssSyncJobInfo | null> => null),
    cancelTask: vi.fn(async (): Promise<void> => undefined),
    clearTaskCancellation: vi.fn(async (): Promise<void> => undefined),
    isTaskCancelled: vi.fn(async (): Promise<boolean> => false),
    getCancelledTaskIds: vi.fn(async (): Promise<Set<string>> => new Set()),
  }
  const catalog = {
    resolveByTitle: vi.fn(async (title: string, resolveOptions: { allowImport: boolean }) => {
      if (typeof options.resolve === 'function') {
        return (
          options.resolve as (title: string, resolveOptions: { allowImport: boolean }) => unknown
        )(title, resolveOptions)
      }
      if (options.resolve !== undefined) return options.resolve
      return {
        animeId: 'anime-1',
        slug: 'frieren',
        titleCn: 'Frieren',
        confidence: 1,
        imported: false,
        source: 'local',
      }
    }),
    ensureEpisode: vi.fn(async (_animeId: string, number: number) => ({
      id: `episode-${number}`,
      number,
      provisional: true,
    })),
  } as unknown as CatalogImportService
  const service = new StubRssService(prisma as unknown as PrismaService, jobs, catalog, items)
  return { service, prisma, catalog, enqueueAcquire, createdTasks }
}

describe('RssService.syncFeed', () => {
  it('creates a pre-bound download task for a matched aggregate item', async () => {
    const feed = makeFeed()
    const { service, prisma, enqueueAcquire, createdTasks } = makeRssService(feed, [
      {
        title: '[Test] Frieren - 02 [1080p].mkv',
        enclosureUrl: 'https://example.com/frieren-02.torrent',
        guid: 'item-1',
        pubDate: '2026-01-02T00:00:00.000Z',
      },
    ])

    const summary = await service.syncFeed('feed-1', 10)

    expect(summary).toMatchObject({ created: 1, skipped: 0, review: 0, failed: 0 })
    expect(createdTasks).toHaveLength(1)
    expect(createdTasks[0]).toMatchObject({
      animeId: 'anime-1',
      episodeId: 'episode-2',
      matchedEpisode: 2,
      matchSource: 'RSS_BOUND',
      sourceUrl: 'https://example.com/frieren-02.torrent',
      state: 'QUEUED',
    })
    expect(prisma.downloadTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        animeId: 'anime-1',
        episodeId: 'episode-2',
        matchSource: 'RSS_BOUND',
        sourceUrl: 'https://example.com/frieren-02.torrent',
      }),
    })
    expect(prisma.rssItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'TASK_CREATED',
          animeId: 'anime-1',
          episodeId: 'episode-2',
        }),
      }),
    )
    expect(enqueueAcquire).toHaveBeenCalledWith('task-1')
  })

  it('applies the per-anime episode offset before creating a task', async () => {
    const feed = makeFeed()
    const { service, createdTasks } = makeRssService(
      feed,
      [
        {
          title: '[Test] Koori no Jouheki - 24 [1080p].mkv',
          enclosureUrl: 'https://example.com/koori-24.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: () => ({
          animeId: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          confidence: 1,
          imported: false,
          source: 'alias',
        }),
        anime: {
          titleCn: '冰之城墙 第二季',
          episodeOffset: -14,
          totalEpisodes: 13,
        },
      },
    )

    const summary = await service.syncFeed('feed-1', 10)

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(createdTasks[0]).toMatchObject({
      animeId: 'anime-s2',
      matchedEpisode: 10,
      matchSource: 'RSS_BOUND',
    })
  })

  it('does not subtract the offset from a season-marked relative episode', async () => {
    const feed = makeFeed()
    const { service, createdTasks } = makeRssService(
      feed,
      [
        {
          title: '[Test] Koori no Jouheki S02E01 [1080p].mkv',
          enclosureUrl: 'https://example.com/koori-s2e01.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: () => ({
          animeId: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          confidence: 1,
          imported: false,
          source: 'alias',
        }),
        anime: {
          titleCn: '冰之城墙 第二季',
          episodeOffset: -14,
          totalEpisodes: 13,
        },
      },
    )

    const summary = await service.syncFeed('feed-1', 10)

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(createdTasks[0]).toMatchObject({
      animeId: 'anime-s2',
      matchedEpisode: 1,
    })
  })

  it('passes an unmarked episode release to catalog matching without a season', async () => {
    const feed = makeFeed()
    const { service, catalog } = makeRssService(feed, [
      {
        title: '[Test] Ao Ashi - 01 [1080p].mkv',
        enclosureUrl: 'https://example.com/ao-ashi-01.torrent',
        guid: null,
        pubDate: null,
      },
    ])

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(catalog.resolveByTitle).toHaveBeenCalledWith(
      'Ao Ashi',
      expect.objectContaining({ season: null }),
    )
  })

  it('matches a season-marked episode release against its season', async () => {
    const feed = makeFeed()
    const { service, catalog } = makeRssService(feed, [
      {
        title: '[Test] Ao Ashi S02E01 [1080p].mkv',
        enclosureUrl: 'https://example.com/ao-ashi-s2e01.torrent',
        guid: null,
        pubDate: null,
      },
    ])

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(catalog.resolveByTitle).toHaveBeenCalledWith(
      'Ao Ashi',
      expect.objectContaining({ season: 2 }),
    )
  })

  it('lets a non-zero feed offset override the anime offset', async () => {
    const feed = makeFeed({ episodeOffset: -48 })
    const { service, createdTasks } = makeRssService(
      feed,
      [
        {
          title: '[Test] Kusuriya no Hitorigoto - 56 [1080p].mkv',
          enclosureUrl: 'https://example.com/kusuriya-56.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: () => ({
          animeId: 'anime-s3',
          slug: 'kusuriya-s3',
          titleCn: '药屋少女的呢喃 第三季',
          confidence: 1,
          imported: false,
          source: 'alias',
        }),
        anime: {
          titleCn: '药屋少女的呢喃 第三季',
          episodeOffset: -14,
          totalEpisodes: 12,
        },
      },
    )

    const summary = await service.syncFeed('feed-1', 10)

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(createdTasks[0]).toMatchObject({ animeId: 'anime-s3', matchedEpisode: 8 })
  })

  it('routes an out-of-range episode to review without creating a provisional episode', async () => {
    const feed = makeFeed()
    const { service, prisma, catalog } = makeRssService(
      feed,
      [
        {
          title: '[Test] Koori no Jouheki - 24 [1080p].mkv',
          enclosureUrl: 'https://example.com/koori-24.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: () => ({
          animeId: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          confidence: 1,
          imported: false,
          source: 'alias',
        }),
        anime: {
          titleCn: '冰之城墙 第二季',
          episodeOffset: 0,
          totalEpisodes: 13,
        },
      },
    )

    const summary = await service.syncFeed('feed-1', 10)

    expect(summary).toMatchObject({ created: 0, review: 1, failed: 0 })
    expect(catalog.ensureEpisode).not.toHaveBeenCalled()
    expect(prisma.downloadTask.create).not.toHaveBeenCalled()
    expect(prisma.rssItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'NEEDS_REVIEW',
          error: expect.stringContaining('Episode 24 is outside 冰之城墙 第二季 (13 episodes)'),
        }),
      }),
    )
  })

  it('routes an unmatched item to review without creating a task', async () => {
    const feed = makeFeed()
    const { service, prisma } = makeRssService(
      feed,
      [
        {
          title: '[Test] Unknown Show - 03 [1080p].mkv',
          enclosureUrl: 'https://example.com/unknown-03.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      { resolve: null },
    )

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 0, skipped: 0, review: 1, failed: 0 })
    expect(prisma.downloadTask.create).not.toHaveBeenCalled()
    expect(prisma.rssItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'NEEDS_REVIEW' }),
      }),
    )
  })

  it('binds a single-anime feed after the first successful match', async () => {
    const feed = makeFeed({ kind: 'SINGLE', animeId: null })
    const { service, prisma } = makeRssService(feed, [
      {
        title: '[Test] Frieren - 02 [1080p].mkv',
        enclosureUrl: 'https://example.com/frieren-02.torrent',
        guid: null,
        pubDate: null,
      },
    ])

    const summary = await service.syncFeed('feed-1')

    expect(summary.created).toBe(1)
    expect(prisma.rssFeed.update).toHaveBeenCalledWith({
      where: { id: 'feed-1' },
      data: { animeId: 'anime-1' },
    })
  })

  it('skips an item whose task was already created', async () => {
    const feed = makeFeed()
    const { service, prisma, catalog } = makeRssService(
      feed,
      [
        {
          title: '[Test] Frieren - 02 [1080p].mkv',
          enclosureUrl: 'https://example.com/frieren-02.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        existingItem: {
          id: 'rss-1',
          feedId: 'feed-1',
          state: 'TASK_CREATED',
          taskId: 'task-existing',
        },
        existingTask: makeTask({ id: 'task-existing', state: 'READY' }),
      },
    )

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 0, skipped: 1 })
    expect(prisma.downloadTask.create).not.toHaveBeenCalled()
    expect(catalog.resolveByTitle).not.toHaveBeenCalled()
  })

  it('skips an ignored RSS item instead of recreating its task', async () => {
    const feed = makeFeed()
    const { service, prisma, catalog } = makeRssService(
      feed,
      [
        {
          title: '[Test] Frieren - 02 [1080p].mkv',
          enclosureUrl: 'https://example.com/frieren-02.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      { existingItem: { id: 'rss-1', feedId: 'feed-1', state: 'IGNORED', taskId: null } },
    )

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 0, skipped: 1 })
    expect(prisma.downloadTask.create).not.toHaveBeenCalled()
    expect(catalog.resolveByTitle).not.toHaveBeenCalled()
  })

  it('matches a star-delimited title through the English alias', async () => {
    const feed = makeFeed()
    const { service, catalog, createdTasks } = makeRssService(
      feed,
      [
        {
          title:
            '六四位元字幕组★与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru★09★1920x1080★AVC AAC MP4★繁体中文',
          enclosureUrl: 'https://example.com/dark-summoner-09.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: (title: string) =>
          title === 'Dark Summoner to Dekiteiru'
            ? {
                animeId: 'anime-dark',
                slug: 'bgm-630160',
                titleCn: '黑暗召唤师在地下恋爱中',
                confidence: 1,
                imported: false,
                source: 'alias',
              }
            : null,
      },
    )

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(createdTasks[0]).toMatchObject({
      animeId: 'anime-dark',
      matchedEpisode: 9,
      matchSource: 'RSS_BOUND',
    })
    expect(vi.mocked(catalog.resolveByTitle).mock.calls.map(([title]) => title)).toEqual([
      '与暗黑召唤师秘密恋爱中',
      'Dark Summoner to Dekiteiru',
    ])
  })

  it('matches a seasonal-prefixed title through its cleaned Chinese title', async () => {
    const feed = makeFeed()
    const { service, catalog, createdTasks } = makeRssService(
      feed,
      [
        {
          title: '【动漫国字幕组】★07月新番[来自深渊][01][720P][简体][MP4]',
          enclosureUrl: 'https://example.com/made-in-abyss-01.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: (title: string) =>
          title === '来自深渊'
            ? {
                animeId: 'anime-abyss',
                slug: 'made-in-abyss',
                titleCn: '来自深渊',
                confidence: 1,
                imported: false,
                source: 'local',
              }
            : null,
      },
    )

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(createdTasks[0]).toMatchObject({
      animeId: 'anime-abyss',
      matchedEpisode: 1,
      matchSource: 'RSS_BOUND',
    })
    expect(vi.mocked(catalog.resolveByTitle).mock.calls.map(([title]) => title)).toEqual([
      '来自深渊',
    ])
  })

  it('imports a compound-episode release through its romaji title candidate', async () => {
    const feed = makeFeed()
    const { service, catalog, createdTasks } = makeRssService(
      feed,
      [
        {
          title:
            '【豌豆字幕组】[药屋少女的呢喃（药师少女的独语）/ Kusuriya no Hitorigoto S3][12(60)][简体][1080P][MP4] （第三季后半2027年4月）',
          enclosureUrl: 'https://example.com/kusuriya-s3-12.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: (title: string) =>
          title === 'Kusuriya no Hitorigoto'
            ? {
                animeId: 'anime-kusuriya',
                slug: 'kusuriya-s3',
                titleCn: '药屋少女的呢喃 第三季',
                confidence: 1,
                imported: false,
                source: 'alias',
              }
            : null,
      },
    )

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 1, review: 0, failed: 0 })
    expect(createdTasks[0]).toMatchObject({
      animeId: 'anime-kusuriya',
      matchedEpisode: 12,
      matchSource: 'RSS_BOUND',
    })
    expect(vi.mocked(catalog.resolveByTitle).mock.calls.map(([title]) => title)).toEqual([
      '药屋少女的呢喃 药师少女的独语',
      'Kusuriya no Hitorigoto',
    ])
  })

  it('routes a range release to review without resolving or creating a task', async () => {
    const feed = makeFeed()
    const { service, prisma, catalog } = makeRssService(feed, [
      {
        title: '[Test] Frieren - 01-12 [1080p].mkv',
        enclosureUrl: 'https://example.com/frieren-batch.torrent',
        guid: null,
        pubDate: null,
      },
    ])

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 0, review: 1, failed: 0 })
    expect(catalog.resolveByTitle).not.toHaveBeenCalled()
    expect(prisma.downloadTask.create).not.toHaveBeenCalled()
    expect(prisma.rssItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'NEEDS_REVIEW',
          error: expect.stringContaining('manual review'),
        }),
      }),
    )
  })

  it('keeps Fate/Zero as one title candidate', async () => {
    const feed = makeFeed()
    const titles: string[] = []
    const { service } = makeRssService(
      feed,
      [
        {
          title: '[Test] Fate/Zero - 03 [1080p].mkv',
          enclosureUrl: 'https://example.com/fate-zero-03.torrent',
          guid: null,
          pubDate: null,
        },
      ],
      {
        resolve: (title: string) => {
          titles.push(title)
          return title === 'Fate/Zero'
            ? {
                animeId: 'anime-fate',
                slug: 'fate-zero',
                titleCn: 'Fate/Zero',
                confidence: 1,
                imported: false,
                source: 'local',
              }
            : null
        },
      },
    )

    await service.syncFeed('feed-1')

    expect(titles).toEqual(['Fate/Zero'])
  })
})
