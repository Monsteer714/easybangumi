import { BadGatewayException, BadRequestException, ConflictException } from '@nestjs/common'
import type { DownloadTask, RssFeed, TaskState } from '@prisma/client'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { JobsPort } from '../jobs/contracts'
import type { PrismaService } from '../prisma/prisma.service'
import { AcquisitionsService } from './acquisitions.service'
import { parseMagnet } from './magnet'
import {
  assertPublicHttpUrl,
  parseRssItems,
  readBodyWithLimit,
  resolvePublicHttpUrl,
  RssService,
  type RssItem,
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
    createdAt: DATE,
    updatedAt: DATE,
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

function createHarness(initialTasks: DownloadTask[] = []) {
  const tasks = initialTasks.map((task) => ({ ...task }))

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

  const update = vi.fn(
    async (args: { where: { id: string }; data: Partial<DownloadTask> }) => {
      const index = tasks.findIndex((task) => task.id === args.where.id)
      if (index === -1) throw new Error('Task not found')
      const updated = { ...tasks[index], ...args.data, updatedAt: new Date() }
      tasks[index] = updated
      return updated
    },
  )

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
      findUnique: vi.fn(async (): Promise<{ id: string; titleCn: string } | null> => ({
        id: 'anime-1',
        titleCn: 'Test Anime',
      })),
    },
    episode: {
      findUnique: vi.fn(async (): Promise<{ id: string; number: number } | null> => ({
        id: 'episode-1',
        number: 1,
      })),
    },
    rssFeed: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(async () => 0),
    },
  }

  const enqueueAcquire = vi.fn(async (_taskId: string): Promise<void> => undefined)
  const jobs: JobsPort = {
    enqueueAcquire,
    enqueueTranscode: vi.fn(
      async (_taskId: string, _episodeId: string, _sourcePath: string): Promise<void> => undefined,
    ),
    enqueueRssSync: vi.fn(async (_feedId?: string): Promise<void> => undefined),
  }

  const syncFeed = vi.fn(async (_feedId?: string) => ({
    feeds: [],
    created: 0,
    skipped: 0,
  }))
  const rss = { syncFeed } as unknown as RssService

  return {
    service: new AcquisitionsService(prisma as unknown as PrismaService, jobs, rss),
    prisma,
    tasks,
    enqueueAcquire,
    syncFeed,
  }
}

const MAGNET =
  'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Frieren+01'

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

    it('rejects an episode that does not exist', async () => {
      const review = makeTask({ state: 'NEEDS_REVIEW' })
      const { service, prisma } = createHarness([review])
      prisma.episode.findUnique.mockResolvedValueOnce(null)

      await expect(
        service.confirmMatch('task-1', { animeId: 'anime-1', episodeNumber: 99 }),
      ).rejects.toBeInstanceOf(BadRequestException)
    })
  })

  describe('feeds', () => {
    it('rejects private feed addresses', async () => {
      const { service, prisma } = createHarness()

      await expect(
        service.createFeed({ name: 'Local', url: 'http://127.0.0.1/feed.xml' }),
      ).rejects.toBeInstanceOf(BadRequestException)
      await expect(
        service.createFeed({ name: 'Local', url: 'http://localhost/feed.xml' }),
      ).rejects.toBeInstanceOf(BadRequestException)

      expect(prisma.rssFeed.create).not.toHaveBeenCalled()
    })

    it('delegates sync to the RSS service', async () => {
      const { service, syncFeed } = createHarness()

      await service.syncFeed('feed-1')

      expect(syncFeed).toHaveBeenCalledWith('feed-1')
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
    expect(assertPublicHttpUrl('https://mikanani.me/RSS/MyBangumi').hostname).toBe(
      'mikanani.me',
    )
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
      (_, index) => `<item><title>Item ${index}</title><enclosure url="https://example.com/${index}.torrent" /></item>`,
    ).join('')
    const xml = `<rss version="2.0"><channel><title>Feed</title>${items}</channel></rss>`

    expect(parseRssItems(xml)).toHaveLength(100)
  })
})

class StubRssService extends RssService {
  constructor(
    prisma: PrismaService,
    jobs: JobsPort,
    private readonly items: RssItem[],
  ) {
    super(prisma, jobs)
  }

  protected override async fetchFeedItems(_feedUrl: string): Promise<RssItem[]> {
    return this.items
  }
}

describe('RssService.syncFeed', () => {
  it('creates tasks only for unseen enclosure URLs and enqueues them', async () => {
    const feed: RssFeed = {
      id: 'feed-1',
      name: 'Test feed',
      url: 'https://example.com/feed.xml',
      active: true,
      lastSyncAt: null,
      lastError: null,
      createdAt: DATE,
      updatedAt: DATE,
    }
    const findMany = vi.fn(async () => [{ sourceUrl: 'https://example.com/existing.torrent' }])
    const create = vi.fn(async (args: { data: Partial<DownloadTask> }) =>
      makeTask({ id: 'task-new', ...args.data }),
    )
    const updateTask = vi.fn(async (args: { where: { id: string } }) =>
      makeTask({ id: args.where.id }),
    )
    const prisma = {
      rssFeed: {
        findUnique: vi.fn(async () => feed),
        update: vi.fn(async () => feed),
      },
      downloadTask: { findMany, create, update: updateTask },
    }
    const enqueueAcquire = vi.fn(async (_taskId: string): Promise<void> => undefined)
    const jobs: JobsPort = {
      enqueueAcquire,
      enqueueTranscode: vi.fn(
        async (_taskId: string, _episodeId: string, _sourcePath: string): Promise<void> =>
          undefined,
      ),
      enqueueRssSync: vi.fn(async (_feedId?: string): Promise<void> => undefined),
    }
    const items: RssItem[] = [
      {
        title: 'Existing',
        enclosureUrl: 'https://example.com/existing.torrent',
        guid: null,
        pubDate: null,
      },
      {
        title: 'New',
        enclosureUrl: 'https://example.com/new.torrent',
        guid: null,
        pubDate: null,
      },
    ]
    const service = new StubRssService(prisma as unknown as PrismaService, jobs, items)

    const summary = await service.syncFeed('feed-1')

    expect(summary).toMatchObject({ created: 1, skipped: 1 })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      data: {
        title: 'New',
        sourceUrl: 'https://example.com/new.torrent',
        state: 'QUEUED',
      },
    })
    expect(enqueueAcquire).toHaveBeenCalledWith('task-new')
  })

  it('skips a P2002 race instead of failing the sync or creating a duplicate', async () => {
    const feed: RssFeed = {
      id: 'feed-1',
      name: 'Test feed',
      url: 'https://example.com/feed.xml',
      active: true,
      lastSyncAt: null,
      lastError: null,
      createdAt: DATE,
      updatedAt: DATE,
    }
    const tasks: DownloadTask[] = []
    // Both concurrent syncs read before either insert, so the second create
    // must observe the database unique constraint.
    const findMany = vi.fn(async () => [])
    const create = vi.fn(async (args: { data: Partial<DownloadTask> }) => {
      if (tasks.some((task) => task.sourceUrl === args.data.sourceUrl)) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
      }
      const task = makeTask({ id: `task-${tasks.length + 1}`, ...args.data })
      tasks.push(task)
      return task
    })
    const prisma = {
      rssFeed: {
        findUnique: vi.fn(async () => feed),
        update: vi.fn(async () => feed),
      },
      downloadTask: {
        findMany,
        create,
        update: vi.fn(async (args: { where: { id: string } }) => makeTask({ id: args.where.id })),
      },
    }
    const enqueueAcquire = vi.fn(async (_taskId: string): Promise<void> => undefined)
    const jobs: JobsPort = {
      enqueueAcquire,
      enqueueTranscode: vi.fn(async (_episodeId: string, _sourcePath: string): Promise<void> => undefined),
      enqueueRssSync: vi.fn(async (_feedId?: string): Promise<void> => undefined),
    }
    const service = new StubRssService(prisma as unknown as PrismaService, jobs, [
      {
        title: 'Concurrent',
        enclosureUrl: 'https://example.com/same.torrent',
        guid: null,
        pubDate: null,
      },
    ])

    const results = await Promise.all([
      service.syncFeed('feed-1'),
      service.syncFeed('feed-1'),
    ])

    expect(tasks).toHaveLength(1)
    expect(create).toHaveBeenCalledTimes(2)
    expect(enqueueAcquire).toHaveBeenCalledTimes(1)
    expect(results.reduce((total, result) => total + result.created, 0)).toBe(1)
    expect(results.every((result) => result.feeds[0]?.error === undefined)).toBe(true)
  })
})
