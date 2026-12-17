import { NotFoundException } from '@nestjs/common'
import { AnimeStatus, MediaState, Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import { CatalogService } from './catalog.service'
import { CatalogListQuerySchema, type CatalogListQuery } from './dto'

interface FakeRow {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  bannerCoverPath: string | null
  year: number | null
  season: string | null
  status: AnimeStatus
  weekday: number | null
  airTime: string | null
  totalEpisodes: number | null
  airedEpisodes: number
  studio: string | null
  source: string | null
  rating: number | null
  rank: number | null
  votes: number | null
  tags: Prisma.JsonValue | null
  genres: string[]
  _count: { episodes: number }
}

function makeRow(overrides: Partial<FakeRow> = {}): FakeRow {
  return {
    id: 'anime-1',
    slug: 'bgm-400602',
    titleCn: '葬送的芙莉莲',
    titleJa: '葬送のフリーレン',
    titleRomaji: "Frieren: Beyond Journey's End",
    coverPath: '/media/covers/bgm-400602.jpg',
    bannerCoverPath: '/media/covers/bgm-400602-banner.jpg',
    year: 2023,
    season: '秋',
    status: AnimeStatus.FINISHED,
    weekday: 1,
    airTime: '23:00',
    totalEpisodes: 28,
    airedEpisodes: 28,
    studio: 'MADHOUSE',
    source: '漫画改',
    rating: 8.6,
    rank: 100,
    votes: 5000,
    tags: [],
    genres: ['奇幻'],
    _count: { episodes: 28 },
    ...overrides,
  }
}

function createPrismaMock() {
  const findMany = vi.fn(async (_args: Prisma.AnimeFindManyArgs): Promise<unknown[]> => [])
  const count = vi.fn(async (_args: Prisma.AnimeCountArgs): Promise<number> => 0)
  const findUnique = vi.fn(async (_args: Prisma.AnimeFindUniqueArgs): Promise<unknown> => null)
  const prisma = {
    anime: { findMany, count, findUnique },
  } as unknown as PrismaService
  return { prisma, findMany, count, findUnique }
}

describe('CatalogService', () => {
  it('builds filters, sorting and pagination for the list endpoint', async () => {
    const { prisma, findMany, count } = createPrismaMock()
    findMany.mockResolvedValueOnce([makeRow()])
    count.mockResolvedValueOnce(1)
    const service = new CatalogService(prisma)

    const query: CatalogListQuery = {
      q: 'frieren',
      genre: '奇幻',
      status: AnimeStatus.AIRING,
      sort: 'rating',
      page: 2,
      pageSize: 48,
    }
    const result = await service.list(query)

    expect(result).toEqual({
      items: [
        {
          id: 'anime-1',
          slug: 'bgm-400602',
          titleCn: '葬送的芙莉莲',
          titleJa: '葬送のフリーレン',
          titleRomaji: "Frieren: Beyond Journey's End",
          coverPath: '/media/covers/bgm-400602.jpg',
          bannerCoverPath: '/media/covers/bgm-400602-banner.jpg',
          year: 2023,
          season: '秋',
          status: AnimeStatus.FINISHED,
          weekday: 1,
          airTime: '23:00',
          totalEpisodes: 28,
          airedEpisodes: 28,
          studio: 'MADHOUSE',
          source: '漫画改',
          rating: 8.6,
          rank: 100,
          votes: 5000,
          tags: [],
          genres: ['奇幻'],
          episodeCount: 28,
        },
      ],
      total: 1,
      page: 2,
      pageSize: 48,
    })

    const args = findMany.mock.calls[0]?.[0]
    expect(args?.where).toEqual({
      OR: [
        { titleCn: { contains: 'frieren', mode: 'insensitive' } },
        { titleJa: { contains: 'frieren', mode: 'insensitive' } },
        { titleRomaji: { contains: 'frieren', mode: 'insensitive' } },
      ],
      genres: { has: '奇幻' },
      status: AnimeStatus.AIRING,
    })
    expect(args?.orderBy).toEqual([
      { rating: { sort: 'desc', nulls: 'last' } },
      { votes: { sort: 'desc', nulls: 'last' } },
      { id: 'asc' },
    ])
    expect(args?.skip).toBe(48)
    expect(args?.take).toBe(48)
  })

  it('clamps page and pageSize defensively', async () => {
    const { prisma, findMany, count } = createPrismaMock()
    findMany.mockResolvedValueOnce([])
    count.mockResolvedValueOnce(0)
    const service = new CatalogService(prisma)

    const query = {
      sort: 'title',
      page: 0,
      pageSize: 500,
    } as unknown as CatalogListQuery
    const result = await service.list(query)

    expect(result.page).toBe(1)
    expect(result.pageSize).toBe(48)
    expect(findMany.mock.calls[0]?.[0].skip).toBe(0)
    expect(findMany.mock.calls[0]?.[0].take).toBe(48)
    expect(findMany.mock.calls[0]?.[0].where).toEqual({})
  })

  it('rejects page sizes above the public limit in the query schema', () => {
    const result = CatalogListQuerySchema.safeParse({ pageSize: '49' })
    expect(result.success).toBe(false)
  })

  it('groups airing anime into all seven weekday buckets', async () => {
    const { prisma, findMany } = createPrismaMock()
    findMany.mockResolvedValueOnce([
      makeRow({ id: 'monday-a', weekday: 1 }),
      makeRow({ id: 'monday-b', weekday: 1 }),
      makeRow({ id: 'friday', weekday: 5 }),
      makeRow({ id: 'no-weekday', weekday: null }),
      makeRow({ id: 'out-of-range', weekday: 9 }),
    ])
    const service = new CatalogService(prisma)

    const days = await service.calendar()

    expect(days).toHaveLength(7)
    expect(days.map((day) => day.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(days[0]?.items.map((item) => item.id)).toEqual(['monday-a', 'monday-b'])
    expect(days[4]?.items.map((item) => item.id)).toEqual(['friday'])
    expect(days[1]?.items).toEqual([])
    expect(days[6]?.items).toEqual([])

    const args = findMany.mock.calls[0]?.[0]
    expect(args?.where).toEqual({ status: AnimeStatus.AIRING, weekday: { not: null } })
  })

  it('throws NotFoundException for an unknown slug', async () => {
    const { prisma, findUnique } = createPrismaMock()
    findUnique.mockResolvedValueOnce(null)
    const service = new CatalogService(prisma)

    await expect(service.getBySlug('missing')).rejects.toBeInstanceOf(NotFoundException)
  })

  it('returns episode sources and counts ready media in detail', async () => {
    const { prisma, findUnique } = createPrismaMock()
    findUnique.mockResolvedValueOnce({
      ...makeRow({ status: AnimeStatus.AIRING }),
      synopsis: 'A story.',
      episodes: [
        {
          id: 'ep-1',
          number: 1,
          sort: 1,
          title: '启程之章',
          titleJa: '旅立ちの章',
          airDate: new Date('2023-09-29T00:00:00.000Z'),
          durationSec: 1440,
          mediaSource: {
            state: MediaState.READY,
            hlsPath: '/media/hls/anime-1/ep-1/master.m3u8',
            directPath: null,
            subtitleTracks: null,
          },
        },
        {
          id: 'ep-2',
          number: 2,
          sort: 2,
          title: '离别之章',
          titleJa: '別れの章',
          airDate: null,
          durationSec: null,
          mediaSource: null,
        },
      ],
    })
    const service = new CatalogService(prisma)

    const detail = await service.getBySlug('bgm-400602')

    expect(detail.synopsis).toBe('A story.')
    expect(detail.mediaReadyCount).toBe(1)
    expect(detail.episodes).toHaveLength(2)
    expect(detail.episodes[0]?.mediaSource).toEqual({
      state: MediaState.READY,
      hlsPath: '/media/hls/anime-1/ep-1/master.m3u8',
      directPath: null,
      subtitleTracks: null,
    })
    expect(detail.episodes[1]?.mediaSource).toBeNull()

    const args = findUnique.mock.calls[0]?.[0]
    expect(args?.where).toEqual({ slug: 'bgm-400602' })
  })

  it('scores acquisition candidates by title match', async () => {
    const { prisma, findMany } = createPrismaMock()
    findMany.mockResolvedValueOnce([
      makeRow(),
      makeRow({
        id: 'anime-2',
        slug: 'bgm-2',
        titleCn: '葬送的芙莉莲 外传',
        titleJa: '',
        titleRomaji: null,
        rating: 7,
      }),
    ])
    const service = new CatalogService(prisma)

    const results = await service.search('葬送的芙莉莲', 10)

    expect(results.map((item) => item.id)).toEqual(['anime-1', 'anime-2'])
    expect(results[0]?.score).toBe(1)
    expect(results[1]?.score).toBe(0.9)
  })

  it('returns distinct sorted genres', async () => {
    const { prisma, findMany } = createPrismaMock()
    findMany.mockResolvedValueOnce([
      { genres: ['奇幻', '治愈', ' 奇幻 '] },
      { genres: ['悬疑', ''] },
    ])
    const service = new CatalogService(prisma)

    const genres = await service.listGenres()
    const expected = ['奇幻', '悬疑', '治愈'].sort((a, b) => a.localeCompare(b, 'zh-Hans'))

    expect(genres).toEqual(expected)
  })
})
