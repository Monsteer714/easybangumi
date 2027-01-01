import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AnimeUpdatesPageSchema, CatalogAnimeSchema } from './schemas/catalog'
import { DownloadTaskSchema } from './schemas/acquisitions-tasks'
import { LibraryEntrySchema, ProgressHistoryPageSchema } from './schemas/library'
import { BangumiStatusSchema } from './schemas/bangumi-auth'
import { PlaybackReadySchema } from './schemas/playback'
import { SystemStatusSchema } from './schemas/observability'
import { buildOpenApiDocument } from './openapi'

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

async function controllerFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await controllerFiles(full)))
    else if (entry.name.endsWith('.controller.ts')) files.push(full)
  }
  return files
}

function normalizePath(route: string): string {
  const joined = route.replace(/\/+/g, '/')
  return joined.replace(/:([A-Za-z0-9_]+)/g, '{$1}')
}

/**
 * Source-level route inventory. Nest registers routes at runtime, which would
 * require a full AppModule with Postgres/Redis; parsing the decorators keeps
 * this test cheap while still failing when a controller endpoint is missing
 * from the OpenAPI registry.
 */
async function controllerRoutes(): Promise<Set<string>> {
  const root = path.resolve(__dirname, '../src')
  const routes = new Set<string>()

  for (const file of await controllerFiles(root)) {
    const source = await readFile(file, 'utf8')
    const controllerMatches = [...source.matchAll(/@Controller\('([^']*)'\)/g)]
    for (let index = 0; index < controllerMatches.length; index += 1) {
      const match = controllerMatches[index]
      const start = match.index ?? 0
      const end = controllerMatches[index + 1]?.index ?? source.length
      const body = source.slice(start, end)
      const base = match[1].replace(/^\/+|\/+$/g, '')
      for (const method of body.matchAll(/@(Get|Post|Put|Patch|Delete)\(\s*(?:'([^']*)')?\s*\)/g)) {
        const sub = (method[2] ?? '').replace(/^\/+|\/+$/g, '')
        const route = normalizePath(`/api/${[base, sub].filter(Boolean).join('/')}`)
        routes.add(`${method[1].toLowerCase()} ${route}`)
      }
    }
  }

  return routes
}

function specRoutes(document: ReturnType<typeof buildOpenApiDocument>): Set<string> {
  const routes = new Set<string>()
  for (const [route, item] of Object.entries(document.paths)) {
    for (const method of HTTP_METHODS) {
      if (item[method] !== undefined) routes.add(`${method} ${route}`)
    }
  }
  return routes
}

function collectRefs(value: unknown, refs: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectRefs(entry, refs)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, entry] of Object.entries(value)) {
    if (key === '$ref' && typeof entry === 'string') refs.add(entry)
    else collectRefs(entry, refs)
  }
}

describe('OpenAPI contract', () => {
  const document = buildOpenApiDocument()
  const validTask = {
    id: 'task-1',
    infohash: 'a'.repeat(40),
    title: 'release',
    magnet: null,
    sourceUrl: null,
    animeId: null,
    episodeId: null,
    state: 'DOWNLOADING',
    progress: 42,
    speedBps: '1048576',
    etaSec: 60,
    savePath: null,
    error: null,
    fileName: null,
    matchConfidence: 0.9,
    matchedEpisode: 3,
    needsReview: false,
    matchSource: 'HEURISTIC',
    createdAt: '2026-12-09T00:00:00.000Z',
    updatedAt: '2026-12-09T00:00:00.000Z',
  }

  it('covers every controller route', async () => {
    const expected = [...(await controllerRoutes())].sort()
    const actual = [...specRoutes(document)].sort()
    expect(expected.length).toBeGreaterThan(40)
    expect(actual).toEqual(expected)
  })

  it('resolves every component reference', () => {
    const refs = new Set<string>()
    collectRefs(document, refs)
    const missing = [...refs].filter((ref) => {
      if (!ref.startsWith('#/components/schemas/')) return false
      const name = ref.slice('#/components/schemas/'.length)
      return !(name in (document.components?.schemas ?? {}))
    })
    expect(missing).toEqual([])
  })

  it('documents cookie session security for guarded routes', () => {
    expect(document.components?.securitySchemes?.sessionCookie).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
    })
    expect(document.paths['/api/library']?.get?.security).toEqual([{ sessionCookie: [] }])
    expect(document.paths['/api/anime']?.get?.security).toEqual([])
    expect(document.paths['/api/auth/bangumi/start']?.post?.security).toEqual([
      { sessionCookie: [] },
    ])
    expect(document.paths['/api/auth/bangumi/callback']?.get?.security).toEqual([])
    expect(document.paths['/api/auth/bangumi/status']?.get?.responses?.['200']).toBeDefined()
    expect(document.paths['/api/auth/bangumi/retry']?.post?.responses?.['200']).toBeDefined()
  })

  it('parses the Bangumi status wire payload', () => {
    const status = {
      enabled: true,
      linked: true,
      bangumiUsername: 'alice',
      lastSyncAt: '2026-12-01T00:00:00.000Z',
      lastError: null,
      pendingCount: 2,
      failedCount: 1,
      needsReauth: false,
    }
    expect(BangumiStatusSchema.parse(status)).toEqual(status)
  })

  it('parses representative wire payloads', () => {
    const anime = {
      id: 'anime-1',
      slug: 'bgm-1',
      titleCn: '测试动画',
      titleJa: 'テスト',
      titleRomaji: null,
      coverPath: '/media/covers/1.jpg',
      bannerCoverPath: '/media/covers/1-banner.jpg',
      year: 2026,
      season: 'SPRING',
      status: 'AIRING',
      weekday: 3,
      airTime: '22:00',
      totalEpisodes: 12,
      airedEpisodes: 4,
      studio: null,
      source: null,
      rating: 8.1,
      rank: 120,
      votes: 42,
      tags: [{ name: '科幻', count: 10 }],
      genres: ['科幻'],
      episodeCount: 12,
    }
    expect(CatalogAnimeSchema.parse(anime)).toEqual(anime)

    expect(DownloadTaskSchema.parse(validTask)).toEqual(validTask)

    const libraryEntry = {
      animeId: 'anime-1',
      status: 'WATCHING',
      addedAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z',
      anime: {
        id: 'anime-1',
        slug: 'bgm-1',
        titleCn: '测试动画',
        titleJa: 'テスト',
        titleRomaji: null,
        coverPath: null,
        year: 2026,
        season: 'SPRING',
        status: 'AIRING',
        totalEpisodes: 12,
        airedEpisodes: 4,
        rating: 8.1,
        genres: [],
      },
      latestProgress: null,
    }
    expect(LibraryEntrySchema.parse(libraryEntry)).toEqual(libraryEntry)

    const playback = {
      ready: true,
      episode: {
        id: 'episode-1',
        number: 1,
        title: null,
        titleJa: null,
        airDate: null,
        durationSec: 1440,
      },
      anime: {
        id: 'anime-1',
        slug: 'bgm-1',
        titleCn: '测试动画',
        titleJa: 'テスト',
        titleRomaji: null,
        coverPath: null,
        year: 2026,
        season: 'SPRING',
        status: 'AIRING',
        totalEpisodes: 12,
        airedEpisodes: 4,
      },
      mediaSource: {
        id: 'media-1',
        state: 'READY',
        width: 1920,
        height: 1080,
        bitrateKbps: 2500,
        posterUrl: null,
      },
      hlsUrl: '/media/streams/1/index.m3u8',
      directUrl: null,
      subtitles: [{ src: '/media/streams/1/sub.vtt', label: '简体', source: 'internal' }],
      trickplayUrl: null,
      durationSec: 1440,
      width: 1920,
      height: 1080,
      progress: {
        positionSec: 300,
        durationSec: 1440,
        completed: false,
        updatedAt: '2026-12-09T00:00:00.000Z',
      },
    }
    expect(PlaybackReadySchema.parse(playback)).toEqual(playback)

    const status = {
      time: '2026-12-09T00:00:00.000Z',
      uptimeSec: 120,
      memoryRssBytes: 1024,
      nodeVersion: 'v20.19.0',
      database: { ok: true, latencyMs: 1 },
      redis: { ok: true, latencyMs: 1 },
      worker: { online: true, ageMs: 1000, heartbeat: null },
      queues: {
        acquisition: { wait: 0, active: 1, completed: 2, failed: 0, delayed: 0, paused: 0 },
        transcode: { wait: 0, active: 0, completed: 0, failed: 0, delayed: 0, paused: 0 },
        maintenance: { wait: 0, active: 0, completed: 0, failed: 0, delayed: 0, paused: 0 },
      },
      tasks: {
        total: 1,
        byState: {
          QUEUED: 0,
          SCRAPING: 0,
          DOWNLOADING: 1,
          IDENTIFYING: 0,
          TRANSCODING: 0,
          SEEDING: 0,
          READY: 0,
          FAILED: 0,
          NEEDS_REVIEW: 0,
        },
        stalledDownloads: 0,
        timedOut: 0,
      },
    }
    expect(SystemStatusSchema.parse(status)).toEqual(status)
  })

  it('parses the anime updates wire payload', () => {
    const page = {
      items: [
        {
          anime: {
            id: 'anime-1',
            slug: 'bgm-1',
            titleCn: '测试动画',
            titleJa: 'テスト',
            titleRomaji: null,
            coverPath: '/media/covers/1.jpg',
            bannerCoverPath: null,
            year: 2026,
            season: '秋',
            totalEpisodes: 12,
            airedEpisodes: 4,
          },
          episode: {
            id: 'episode-1',
            animeId: 'anime-1',
            number: 4,
            title: null,
            titleJa: null,
            durationSec: 1440,
          },
          day: '2027-01-01',
          readyAt: '2026-12-31T16:30:00.000Z',
        },
      ],
      nextCursor: null,
    }
    expect(AnimeUpdatesPageSchema.parse(page)).toEqual(page)
    expect(() => AnimeUpdatesPageSchema.parse({ items: [{ manga: null }] })).toThrow()
  })

  it('parses the progress history wire payload', () => {
    const page = {
      items: [
        {
          episodeId: 'episode-1',
          positionSec: 300,
          durationSec: 1440,
          completed: false,
          updatedAt: '2026-12-09T00:00:00.000Z',
          episode: {
            id: 'episode-1',
            animeId: 'anime-1',
            number: 2,
            title: null,
            titleJa: null,
            durationSec: 1440,
          },
          anime: {
            id: 'anime-1',
            slug: 'bgm-1',
            titleCn: '测试动画',
            titleJa: 'テスト',
            titleRomaji: null,
            coverPath: '/media/covers/1.jpg',
            bannerCoverPath: null,
          },
        },
      ],
      nextCursor: 'abc',
    }
    expect(ProgressHistoryPageSchema.parse(page)).toEqual(page)
    expect(ProgressHistoryPageSchema.safeParse({ items: [], nextCursor: null }).success).toBe(true)
    expect(() => ProgressHistoryPageSchema.parse({ items: [{ episodeId: 'x' }] })).toThrow()
  })

  it('rejects malformed wire payloads', () => {
    expect(() => DownloadTaskSchema.parse({ ...validTask, state: 'NOT_A_STATE' })).toThrow()
    expect(() => DownloadTaskSchema.parse({ ...validTask, createdAt: 'not-a-date' })).toThrow()
    expect(() => CatalogAnimeSchema.parse({ id: 'anime-1' })).toThrow()
  })
})
