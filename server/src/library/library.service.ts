import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { LibraryStatus, Prisma } from '@prisma/client'
import {
  backfillCompletedEpisodeEvents,
  bestEffortEnqueueBangumiSync,
  cancelPendingOutboxForAnime,
  enqueueCollectionStatusEvent,
  enqueueEpisodeWatchedEvent,
  findLinkedBangumiAccountId,
} from '../bangumi/bangumi-outbox'
import { JOBS_PORT, type JobsPort } from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'
import {
  type AnimeSummary,
  type ContinueWatchingItem,
  type DeleteLibraryEntryResult,
  type EpisodeSummary,
  type LibraryEntryView,
  type LibraryListQuery,
  type LibraryStats,
  type ProgressHistoryItem,
  type ProgressHistoryPage,
  type ProgressHistoryQuery,
  type ProgressView,
  type SavedLibraryEntry,
  type SavedProgress,
  type UpdateProgressInput,
} from './dto'
import { isEpisodeCompleted } from './progress'

const animeSummarySelect = {
  id: true,
  slug: true,
  titleCn: true,
  titleJa: true,
  titleRomaji: true,
  coverPath: true,
  year: true,
  season: true,
  status: true,
  totalEpisodes: true,
  airedEpisodes: true,
  rating: true,
  genres: true,
} satisfies Prisma.AnimeSelect

const episodeSummarySelect = {
  id: true,
  animeId: true,
  number: true,
  title: true,
  titleJa: true,
  durationSec: true,
} satisfies Prisma.EpisodeSelect

const libraryEntryInclude = {
  anime: { select: animeSummarySelect },
} satisfies Prisma.LibraryEntryInclude

const progressInclude = {
  episode: { select: episodeSummarySelect },
} satisfies Prisma.WatchProgressInclude

const continueProgressInclude = {
  episode: {
    select: {
      ...episodeSummarySelect,
      anime: { select: animeSummarySelect },
    },
  },
} satisfies Prisma.WatchProgressInclude

interface LibraryEntryRow {
  animeId: string
  status: LibraryStatus
  addedAt: Date
  updatedAt: Date
  anime: AnimeSummary
}

interface ProgressRow {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: Date
  episode: EpisodeSummary
}

interface ContinueProgressRow {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: Date
  episode: EpisodeSummary & { anime: AnimeSummary }
}

interface HistoryAnimeRow {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: Date
  animeId: string
  episodeNumber: number
  episodeTitle: string | null
  episodeTitleJa: string | null
  episodeDurationSec: number | null
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  bannerCoverPath: string | null
}

interface HistoryCursor {
  updatedAt: Date
  animeId: string
}

const HISTORY_CURSOR_ID = /^[a-zA-Z0-9_-]{1,128}$/

function encodeHistoryCursor(cursor: HistoryCursor): string {
  return Buffer.from(
    JSON.stringify({ t: cursor.updatedAt.toISOString(), a: cursor.animeId }),
    'utf8',
  ).toString('base64url')
}

function decodeHistoryCursor(raw: string): HistoryCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid cursor')
    const { t, a } = parsed as { t?: unknown; a?: unknown }
    if (typeof t !== 'string' || typeof a !== 'string' || !HISTORY_CURSOR_ID.test(a)) {
      throw new Error('Invalid cursor')
    }
    const updatedAt = new Date(t)
    if (Number.isNaN(updatedAt.getTime())) throw new Error('Invalid cursor')
    return { updatedAt, animeId: a }
  } catch {
    throw new BadRequestException('Invalid cursor')
  }
}

@Injectable()
export class LibraryService {
  private readonly logger = new Logger(LibraryService.name)

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(JOBS_PORT) private readonly jobs?: JobsPort,
  ) {}

  private enqueueOutboxEvents(seqs: number[]): void {
    bestEffortEnqueueBangumiSync(this.jobs, seqs, (seq) => {
      this.logger.warn(`Failed to enqueue Bangumi outbox event ${seq}`)
    })
  }

  async list(userId: string, query: LibraryListQuery): Promise<LibraryEntryView[]> {
    const entries: LibraryEntryRow[] = await this.prisma.libraryEntry.findMany({
      where: {
        userId,
        ...(query.status ? { status: query.status } : {}),
      },
      include: libraryEntryInclude,
      orderBy: { updatedAt: 'desc' },
    })
    if (entries.length === 0) return []

    const animeIds = entries.map((entry) => entry.animeId)
    const progressRows: ProgressRow[] = await this.prisma.watchProgress.findMany({
      where: {
        userId,
        episode: { animeId: { in: animeIds } },
      },
      include: progressInclude,
      orderBy: { updatedAt: 'desc' },
    })

    const latestByAnime = new Map<string, ProgressRow>()
    for (const row of progressRows) {
      const current = latestByAnime.get(row.episode.animeId)
      if (!current || row.updatedAt.getTime() > current.updatedAt.getTime()) {
        latestByAnime.set(row.episode.animeId, row)
      }
    }

    return entries
      .slice()
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
      .map((entry) => {
        const latest = latestByAnime.get(entry.animeId)
        return {
          animeId: entry.animeId,
          status: entry.status,
          addedAt: entry.addedAt,
          updatedAt: entry.updatedAt,
          anime: entry.anime,
          latestProgress: latest ? this.toProgressView(latest) : null,
        }
      })
  }

  async setStatus(
    userId: string,
    animeId: string,
    status: LibraryStatus,
  ): Promise<SavedLibraryEntry> {
    const { entry, seqs } = await this.prisma.$transaction(async (tx) => {
      const anime = await tx.anime.findUnique({
        where: { id: animeId },
        select: { id: true },
      })
      if (!anime) throw new NotFoundException('Anime not found')

      const now = new Date()
      const key = { userId_animeId: { userId, animeId } }
      const existing = await tx.libraryEntry.findUnique({ where: key })
      const outboxSeqs: number[] = []
      let saved = existing
      if (!existing) {
        saved = await tx.libraryEntry.create({ data: { userId, animeId, status } })
        const accountId = await findLinkedBangumiAccountId(tx, userId)
        if (accountId) {
          outboxSeqs.push(await enqueueCollectionStatusEvent(tx, accountId, animeId, status, now))
          outboxSeqs.push(
            ...(await backfillCompletedEpisodeEvents(tx, accountId, userId, animeId, now)),
          )
        }
      } else if (existing.status !== status) {
        saved = await tx.libraryEntry.update({ where: key, data: { status } })
        const accountId = await findLinkedBangumiAccountId(tx, userId)
        if (accountId) {
          outboxSeqs.push(await enqueueCollectionStatusEvent(tx, accountId, animeId, status, now))
        }
      }
      if (!saved) throw new NotFoundException('Library entry not found')

      return {
        seqs: outboxSeqs,
        entry: {
          animeId: saved.animeId,
          status: saved.status,
          addedAt: saved.addedAt,
          updatedAt: saved.updatedAt,
        },
      }
    })
    this.enqueueOutboxEvents(seqs)
    return entry
  }

  async remove(userId: string, animeId: string): Promise<DeleteLibraryEntryResult> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.libraryEntry.deleteMany({
        where: { userId, animeId },
      })
      await cancelPendingOutboxForAnime(tx, userId, animeId)
      return { deleted: result.count > 0 }
    })
  }

  async continueWatching(userId: string): Promise<ContinueWatchingItem[]> {
    const [rows, entries] = await Promise.all([
      this.prisma.watchProgress.findMany({
        where: { userId },
        include: continueProgressInclude,
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.libraryEntry.findMany({
        where: { userId },
        select: { animeId: true },
      }),
    ])
    const followedAnimeIds = new Set(entries.map((entry) => entry.animeId))

    const latestByAnime = new Map<string, ContinueProgressRow>()
    for (const row of rows) {
      const animeId = row.episode.animeId
      if (!followedAnimeIds.has(animeId)) continue
      const current = latestByAnime.get(animeId)
      if (!current || row.updatedAt.getTime() > current.updatedAt.getTime()) {
        latestByAnime.set(animeId, row)
      }
    }

    return [...latestByAnime.values()]
      .filter((row) => !this.isWatched(row))
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
      .map((row) => ({
        ...this.toProgressView(row),
        anime: row.episode.anime,
      }))
  }

  async history(userId: string, query: ProgressHistoryQuery): Promise<ProgressHistoryPage> {
    const term = query.q?.trim()
    const cursor = query.cursor ? decodeHistoryCursor(query.cursor) : null
    const termFilter = term
      ? Prisma.sql`AND (
          STRPOS(LOWER(a."titleCn"), LOWER(${term})) > 0
          OR STRPOS(LOWER(a."titleJa"), LOWER(${term})) > 0
          OR STRPOS(LOWER(COALESCE(a."titleRomaji", '')), LOWER(${term})) > 0
        )`
      : Prisma.empty
    // One item per anime: its most recently updated WatchProgress row.
    // updatedAt is stored as a UTC wall-clock timestamp; AT TIME ZONE 'UTC'
    // yields a timestamptz so the Date cursor does not depend on session TZ.
    const cursorFilter = cursor
      ? Prisma.sql`WHERE (
          (latest."updatedAt" AT TIME ZONE 'UTC') < ${cursor.updatedAt}
          OR (
            (latest."updatedAt" AT TIME ZONE 'UTC') = ${cursor.updatedAt}
            AND latest."animeId" < ${cursor.animeId}
          )
        )`
      : Prisma.empty

    const rows = await this.prisma.$queryRaw<HistoryAnimeRow[]>(Prisma.sql`
      WITH latest AS (
        SELECT DISTINCT ON (e."animeId")
          wp."episodeId",
          wp."positionSec",
          wp."durationSec",
          wp."completed",
          wp."updatedAt",
          e."animeId",
          e.number AS "episodeNumber",
          e.title AS "episodeTitle",
          e."titleJa" AS "episodeTitleJa",
          e."durationSec" AS "episodeDurationSec",
          a.slug,
          a."titleCn",
          a."titleJa",
          a."titleRomaji",
          a."coverPath",
          a."bannerCoverPath"
        FROM "WatchProgress" wp
        JOIN "Episode" e ON e.id = wp."episodeId"
        JOIN "Anime" a ON a.id = e."animeId"
        WHERE wp."userId" = ${userId}
        ${termFilter}
        ORDER BY e."animeId", wp."updatedAt" DESC, wp."episodeId" DESC
      )
      SELECT * FROM latest
      ${cursorFilter}
      ORDER BY latest."updatedAt" DESC, latest."animeId" DESC
      LIMIT ${query.limit + 1}
    `)

    const hasMore = rows.length > query.limit
    const page = rows.slice(0, query.limit)
    const last = page[page.length - 1]
    const items: ProgressHistoryItem[] = page.map((row) => ({
      episodeId: row.episodeId,
      positionSec: row.positionSec,
      durationSec: row.durationSec,
      completed: isEpisodeCompleted(row),
      updatedAt: row.updatedAt,
      episode: {
        id: row.episodeId,
        animeId: row.animeId,
        number: row.episodeNumber,
        title: row.episodeTitle,
        titleJa: row.episodeTitleJa,
        durationSec: row.episodeDurationSec,
      },
      anime: {
        id: row.animeId,
        slug: row.slug,
        titleCn: row.titleCn,
        titleJa: row.titleJa,
        titleRomaji: row.titleRomaji,
        coverPath: row.coverPath,
        bannerCoverPath: row.bannerCoverPath,
      },
    }))
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeHistoryCursor({ updatedAt: last.updatedAt, animeId: last.animeId })
          : null,
    }
  }

  async stats(userId: string): Promise<LibraryStats> {
    const [groups, progressRows] = await Promise.all([
      this.prisma.libraryEntry.groupBy({
        by: ['status'],
        where: { userId },
        _count: { _all: true },
      }),
      this.prisma.watchProgress.findMany({
        where: { userId },
        select: { positionSec: true, durationSec: true, completed: true },
      }),
    ])

    const statusCounts: Record<LibraryStatus, number> = {
      WATCHING: 0,
      WISH: 0,
      DONE: 0,
    }
    for (const group of groups) {
      statusCounts[group.status] = group._count._all
    }

    let episodesWatched = 0
    let watchedSeconds = 0
    for (const row of progressRows) {
      if (!this.isWatched(row)) continue
      episodesWatched += 1
      watchedSeconds += Math.max(0, row.durationSec)
    }

    return {
      statusCounts,
      episodesWatched,
      minutesWatched: Math.round(watchedSeconds / 60),
      hoursWatched: Math.round((watchedSeconds / 3600) * 10) / 10,
    }
  }

  async updateProgress(
    userId: string,
    episodeId: string,
    input: UpdateProgressInput,
  ): Promise<SavedProgress> {
    const { progress, seqs } = await this.prisma.$transaction(async (tx) => {
      const episode = await tx.episode.findUnique({
        where: { id: episodeId },
        select: { id: true, animeId: true },
      })
      if (!episode) throw new NotFoundException('Episode not found')

      const durationSec = Math.max(1, Math.round(input.durationSec))
      const positionSec = Math.min(durationSec, Math.max(0, Math.round(input.positionSec)))
      const completed = isEpisodeCompleted({
        positionSec,
        durationSec,
        completed: input.completed,
      })
      // Requests without a client timestamp keep last-write-wins semantics; only
      // timestamped writes are ordered against the stored client timestamp.
      const clientUpdatedAt = input.clientUpdatedAt ?? new Date()
      const now = new Date()

      const existing = await tx.watchProgress.findUnique({
        where: { userId_episodeId: { userId, episodeId } },
        select: { completed: true },
      })
      let accepted: boolean
      let previousCompleted = false

      if (!existing) {
        // Create only when the row is absent; never overwrite existing progress here.
        const created = await tx.watchProgress.createMany({
          data: [
            {
              userId,
              episodeId,
              positionSec,
              durationSec,
              completed,
              clientUpdatedAt,
              updatedAt: now,
            },
          ],
          skipDuplicates: true,
        })
        accepted = created.count > 0
      } else {
        previousCompleted = existing.completed
        // The condition is evaluated atomically by the database, so a delayed
        // request cannot overwrite a newer stored write. Equal timestamps are
        // treated as a repeated write and are idempotent.
        const updated = await tx.watchProgress.updateMany({
          where: {
            userId,
            episodeId,
            clientUpdatedAt: { lt: clientUpdatedAt },
          },
          data: { positionSec, durationSec, completed, clientUpdatedAt },
        })
        accepted = updated.count > 0
      }

      const savedProgress = await tx.watchProgress.findUniqueOrThrow({
        where: { userId_episodeId: { userId, episodeId } },
        select: {
          episodeId: true,
          positionSec: true,
          durationSec: true,
          completed: true,
          updatedAt: true,
        },
      })
      const progressView = {
        ...savedProgress,
        completed: isEpisodeCompleted(savedProgress),
      }

      if (!accepted) return { progress: progressView, seqs: [] as number[] }

      const entry = await tx.libraryEntry.findUnique({
        where: { userId_animeId: { userId, animeId: episode.animeId } },
        select: { status: true },
      })
      if (!entry) return { progress: progressView, seqs: [] as number[] }

      const promotion =
        entry.status === LibraryStatus.WISH
          ? await tx.libraryEntry.updateMany({
              where: { userId, animeId: episode.animeId, status: LibraryStatus.WISH },
              data: { status: LibraryStatus.WATCHING },
            })
          : { count: 0 }
      const promoted = promotion.count > 0
      const completedTransition = completed && !previousCompleted
      const seqs: number[] = []
      if (!promoted && !completedTransition) {
        return { progress: progressView, seqs }
      }

      const accountId = await findLinkedBangumiAccountId(tx, userId)
      if (!accountId) return { progress: progressView, seqs }
      if (promoted) {
        seqs.push(
          await enqueueCollectionStatusEvent(
            tx,
            accountId,
            episode.animeId,
            LibraryStatus.WATCHING,
            now,
          ),
        )
      }
      if (completedTransition) {
        const seq = await enqueueEpisodeWatchedEvent(tx, accountId, episode.animeId, episodeId, now)
        if (seq !== null) seqs.push(seq)
      }
      return { progress: progressView, seqs }
    })
    this.enqueueOutboxEvents(seqs)
    return progress
  }

  private isWatched(row: Pick<ProgressRow, 'positionSec' | 'durationSec' | 'completed'>): boolean {
    return isEpisodeCompleted(row)
  }

  private toProgressView(row: ProgressRow): ProgressView {
    return {
      episodeId: row.episodeId,
      positionSec: row.positionSec,
      durationSec: row.durationSec,
      completed: this.isWatched(row),
      updatedAt: row.updatedAt,
      episode: {
        id: row.episode.id,
        animeId: row.episode.animeId,
        number: row.episode.number,
        title: row.episode.title,
        titleJa: row.episode.titleJa,
        durationSec: row.episode.durationSec,
      },
    }
  }
}
