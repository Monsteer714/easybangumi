import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { AnimeStatus, MediaState, Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import type { CatalogListQuery, CatalogUpdatesQuery } from './dto'

const MAX_PAGE_SIZE = 48
const MAX_SEARCH_CANDIDATES = 60

const summarySelect = {
  id: true,
  slug: true,
  titleCn: true,
  titleJa: true,
  titleRomaji: true,
  coverPath: true,
  bannerCoverPath: true,
  year: true,
  season: true,
  status: true,
  weekday: true,
  airTime: true,
  totalEpisodes: true,
  airedEpisodes: true,
  studio: true,
  source: true,
  rating: true,
  rank: true,
  votes: true,
  tags: true,
  genres: true,
  _count: { select: { episodes: true } },
} satisfies Prisma.AnimeSelect

const episodeSelect = {
  id: true,
  number: true,
  sort: true,
  title: true,
  titleJa: true,
  airDate: true,
  durationSec: true,
  mediaSource: {
    select: {
      state: true,
      hlsPath: true,
      directPath: true,
      subtitleTracks: true,
    },
  },
} satisfies Prisma.EpisodeSelect

type SummaryRow = Prisma.AnimeGetPayload<{ select: typeof summarySelect }>

export interface AnimeSummary {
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
  episodeCount: number
}

export interface EpisodeMediaSummary {
  state: MediaState
  hlsPath: string | null
  directPath: string | null
  subtitleTracks: Prisma.JsonValue | null
}

export interface EpisodeSummary {
  id: string
  number: number
  sort: number | null
  title: string | null
  titleJa: string | null
  airDate: Date | null
  durationSec: number | null
  mediaSource: EpisodeMediaSummary | null
}

export interface AnimeDetail extends AnimeSummary {
  synopsis: string | null
  mediaReadyCount: number
  episodes: EpisodeSummary[]
}

export interface AnimeListResult {
  items: AnimeSummary[]
  total: number
  page: number
  pageSize: number
}

export interface CalendarDay {
  weekday: number
  items: AnimeSummary[]
}

export interface AnimeSearchCandidate extends AnimeSummary {
  score: number
}

export interface AnimeUpdateAnime {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  bannerCoverPath: string | null
  year: number | null
  season: string | null
  totalEpisodes: number | null
  airedEpisodes: number
}

export interface AnimeUpdateEpisode {
  id: string
  animeId: string
  number: number
  title: string | null
  titleJa: string | null
  durationSec: number | null
}

export interface AnimeUpdateItem {
  anime: AnimeUpdateAnime
  episode: AnimeUpdateEpisode
  /** Calendar day of readyAt in Asia/Shanghai (UTC+8), formatted YYYY-MM-DD. */
  day: string
  readyAt: Date
}

export interface AnimeUpdatesPage {
  items: AnimeUpdateItem[]
  nextCursor: string | null
}

interface AnimeUpdateRow {
  animeId: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  bannerCoverPath: string | null
  year: number | null
  season: string | null
  totalEpisodes: number | null
  airedEpisodes: number
  episodeId: string
  episodeNumber: number
  episodeTitle: string | null
  episodeTitleJa: string | null
  durationSec: number | null
  day: string
  readyAt: Date
}

interface UpdatesCursor {
  readyAt: Date
  animeId: string
}

const UPDATES_CURSOR_ID = /^[a-zA-Z0-9_-]{1,128}$/

function encodeUpdatesCursor(cursor: UpdatesCursor): string {
  return Buffer.from(
    JSON.stringify({ t: cursor.readyAt.toISOString(), a: cursor.animeId }),
    'utf8',
  ).toString('base64url')
}

function decodeUpdatesCursor(raw: string): UpdatesCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid cursor')
    const { t, a } = parsed as { t?: unknown; a?: unknown }
    if (typeof t !== 'string' || typeof a !== 'string' || !UPDATES_CURSOR_ID.test(a)) {
      throw new Error('Invalid cursor')
    }
    const readyAt = new Date(t)
    if (Number.isNaN(readyAt.getTime())) throw new Error('Invalid cursor')
    return { readyAt, animeId: a }
  } catch {
    throw new BadRequestException('Invalid cursor')
  }
}

function normalizeForMatch(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

function scoreTitles(keyword: string, row: SummaryRow): number {
  const needle = normalizeForMatch(keyword)
  if (needle.length === 0) return 0

  const titles = [row.titleCn, row.titleJa, row.titleRomaji].filter(
    (title): title is string => typeof title === 'string' && title.trim() !== '',
  )

  let best = 0
  for (const title of titles) {
    const candidate = normalizeForMatch(title)
    if (candidate.length === 0) continue
    if (candidate === needle) return 1
    if (candidate.startsWith(needle) || needle.startsWith(candidate)) {
      best = Math.max(best, 0.9)
    } else if (candidate.includes(needle)) {
      best = Math.max(best, 0.75)
    }
  }
  return Math.round(best * 100) / 100
}

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: CatalogListQuery): Promise<AnimeListResult> {
    const page = Math.max(1, Math.trunc(query.page))
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(query.pageSize)))
    const where = this.buildWhere(query)

    const [rows, total] = await Promise.all([
      this.prisma.anime.findMany({
        where,
        orderBy: this.buildOrderBy(query.sort),
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: summarySelect,
      }),
      this.prisma.anime.count({ where }),
    ])

    return {
      items: rows.map((row) => this.toSummary(row)),
      total,
      page,
      pageSize,
    }
  }

  async getBySlug(slug: string): Promise<AnimeDetail> {
    const row = await this.prisma.anime.findUnique({
      where: { slug },
      select: {
        ...summarySelect,
        synopsis: true,
        episodes: {
          orderBy: { number: 'asc' },
          select: episodeSelect,
        },
      },
    })

    if (!row) {
      throw new NotFoundException(`Anime "${slug}" not found`)
    }

    const { episodes, synopsis, ...summaryRow } = row
    return {
      ...this.toSummary(summaryRow),
      synopsis,
      mediaReadyCount: episodes.filter((episode) => episode.mediaSource?.state === MediaState.READY)
        .length,
      episodes,
    }
  }

  async getEpisodesBySlug(slug: string): Promise<EpisodeSummary[]> {
    const anime = await this.getBySlug(slug)
    return anime.episodes
  }

  /**
   * Returns all seven weekday buckets, including empty ones, so clients can
   * render a stable weekly calendar without filling gaps themselves.
   */
  async calendar(): Promise<CalendarDay[]> {
    const rows = await this.prisma.anime.findMany({
      where: {
        status: AnimeStatus.AIRING,
        weekday: { not: null },
      },
      orderBy: [
        { weekday: 'asc' },
        { airTime: 'asc' },
        { rating: { sort: 'desc', nulls: 'last' } },
        { titleCn: 'asc' },
      ],
      select: summarySelect,
    })

    const days: CalendarDay[] = Array.from({ length: 7 }, (_, index) => ({
      weekday: index + 1,
      items: [],
    }))
    for (const row of rows) {
      if (row.weekday === null || row.weekday < 1 || row.weekday > 7) continue
      days[row.weekday - 1]?.items.push(this.toSummary(row))
    }
    return days
  }

  /**
   * Matching helper for the acquisition pipeline. The schema has no dedicated
   * alias column; the infobox Latin alias is synced into titleRomaji, so the
   * three title columns cover Chinese, Japanese and romanized aliases.
   */
  async search(keyword: string, limit = 10): Promise<AnimeSearchCandidate[]> {
    const term = keyword.trim().slice(0, 100)
    if (term.length === 0) return []

    const safeLimit = Math.min(20, Math.max(1, Math.trunc(limit) || 10))
    const contains = { contains: term, mode: Prisma.QueryMode.insensitive } as const
    const rows = await this.prisma.anime.findMany({
      where: {
        OR: [
          { titleCn: contains },
          { titleJa: contains },
          { titleRomaji: contains },
          { slug: contains },
        ],
      },
      orderBy: [{ rating: { sort: 'desc', nulls: 'last' } }, { titleCn: 'asc' }],
      take: Math.min(MAX_SEARCH_CANDIDATES, safeLimit * 4),
      select: summarySelect,
    })

    return rows
      .map((row) => ({
        ...this.toSummary(row),
        score: scoreTitles(term, row),
      }))
      .sort((left, right) => right.score - left.score || left.titleCn.localeCompare(right.titleCn))
      .slice(0, safeLimit)
  }

  async updates(query: CatalogUpdatesQuery): Promise<AnimeUpdatesPage> {
    const cursor = query.cursor ? decodeUpdatesCursor(query.cursor) : null
    // readyAt is stored as a UTC wall-clock timestamp; AT TIME ZONE 'UTC'
    // yields a timestamptz so the Date cursor does not depend on session TZ.
    const cursorFilter = cursor
      ? Prisma.sql`WHERE (
          (grouped."readyAt" AT TIME ZONE 'UTC') < ${cursor.readyAt}
          OR (
            (grouped."readyAt" AT TIME ZONE 'UTC') = ${cursor.readyAt}
            AND grouped."animeId" < ${cursor.animeId}
          )
        )`
      : Prisma.empty
    const rows = await this.prisma.$queryRaw<AnimeUpdateRow[]>(Prisma.sql`
      WITH grouped AS (
        SELECT DISTINCT ON (e."animeId", (ms."readyAt" + INTERVAL '8 hours')::date)
          a.id AS "animeId",
          a.slug,
          a."titleCn",
          a."titleJa",
          a."titleRomaji",
          a."coverPath",
          a."bannerCoverPath",
          a.year,
          a.season,
          a."totalEpisodes",
          a."airedEpisodes",
          e.id AS "episodeId",
          e.number AS "episodeNumber",
          e.title AS "episodeTitle",
          e."titleJa" AS "episodeTitleJa",
          e."durationSec",
          to_char((ms."readyAt" + INTERVAL '8 hours')::date, 'YYYY-MM-DD') AS "day",
          ms."readyAt"
        FROM "MediaSource" ms
        JOIN "Episode" e ON e.id = ms."episodeId"
        JOIN "Anime" a ON a.id = e."animeId"
        WHERE ms.state = 'READY'
          AND ms."readyAt" IS NOT NULL
          AND (ms."hlsPath" IS NOT NULL OR ms."directPath" IS NOT NULL)
          AND a.status = 'AIRING'
        ORDER BY
          e."animeId",
          (ms."readyAt" + INTERVAL '8 hours')::date,
          ms."readyAt" DESC,
          e.id DESC
      )
      SELECT * FROM grouped
      ${cursorFilter}
      ORDER BY grouped."readyAt" DESC, grouped."animeId" DESC
      LIMIT ${query.limit + 1}
    `)

    const hasMore = rows.length > query.limit
    const page = rows.slice(0, query.limit)
    const last = page[page.length - 1]
    return {
      items: page.map((row) => ({
        anime: {
          id: row.animeId,
          slug: row.slug,
          titleCn: row.titleCn,
          titleJa: row.titleJa,
          titleRomaji: row.titleRomaji,
          coverPath: row.coverPath,
          bannerCoverPath: row.bannerCoverPath,
          year: row.year,
          season: row.season,
          totalEpisodes: row.totalEpisodes,
          airedEpisodes: row.airedEpisodes,
        },
        episode: {
          id: row.episodeId,
          animeId: row.animeId,
          number: row.episodeNumber,
          title: row.episodeTitle,
          titleJa: row.episodeTitleJa,
          durationSec: row.durationSec,
        },
        day: row.day,
        readyAt: row.readyAt,
      })),
      nextCursor:
        hasMore && last
          ? encodeUpdatesCursor({ readyAt: last.readyAt, animeId: last.animeId })
          : null,
    }
  }

  async listGenres(): Promise<string[]> {
    const rows = await this.prisma.anime.findMany({ select: { genres: true } })
    const genres = new Set<string>()
    for (const row of rows) {
      for (const genre of row.genres) {
        const trimmed = genre.trim()
        if (trimmed.length > 0) genres.add(trimmed)
      }
    }
    return [...genres].sort((left, right) => left.localeCompare(right, 'zh-Hans'))
  }

  private buildWhere(query: CatalogListQuery): Prisma.AnimeWhereInput {
    const where: Prisma.AnimeWhereInput = {}
    const term = query.q?.trim()

    if (term) {
      const contains = { contains: term, mode: Prisma.QueryMode.insensitive } as const
      where.OR = [{ titleCn: contains }, { titleJa: contains }, { titleRomaji: contains }]
    }
    if (query.genre) {
      where.genres = { has: query.genre }
    }
    if (query.status) {
      where.status = query.status
    }
    return where
  }

  private buildOrderBy(sort: CatalogListQuery['sort']): Prisma.AnimeOrderByWithRelationInput[] {
    switch (sort) {
      case 'rating':
        return [
          { rating: { sort: 'desc', nulls: 'last' } },
          { votes: { sort: 'desc', nulls: 'last' } },
          { id: 'asc' },
        ]
      case 'popularity':
        return [
          { votes: { sort: 'desc', nulls: 'last' } },
          { rating: { sort: 'desc', nulls: 'last' } },
          { id: 'asc' },
        ]
      case 'date':
        return [{ year: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }]
      case 'title':
        return [{ titleCn: 'asc' }, { id: 'asc' }]
    }
  }

  private toSummary(row: SummaryRow): AnimeSummary {
    return {
      id: row.id,
      slug: row.slug,
      titleCn: row.titleCn,
      titleJa: row.titleJa,
      titleRomaji: row.titleRomaji,
      coverPath: row.coverPath,
      bannerCoverPath: row.bannerCoverPath,
      year: row.year,
      season: row.season,
      status: row.status,
      weekday: row.weekday,
      airTime: row.airTime,
      totalEpisodes: row.totalEpisodes,
      airedEpisodes: row.airedEpisodes,
      studio: row.studio,
      source: row.source,
      rating: row.rating,
      rank: row.rank,
      votes: row.votes,
      tags: row.tags,
      genres: row.genres,
      episodeCount: row._count.episodes,
    }
  }
}
