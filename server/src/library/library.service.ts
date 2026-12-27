import { Injectable, NotFoundException } from '@nestjs/common'
import { AnimeStatus, LibraryStatus, type Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import {
  type AnimeSummary,
  type ContinueWatchingItem,
  type DeleteLibraryEntryResult,
  type EpisodeSummary,
  type LibraryEntryView,
  type LibraryListQuery,
  type LibraryStats,
  type ProgressView,
  type SavedLibraryEntry,
  type SavedProgress,
  type UpdateProgressInput,
} from './dto'

const WATCHED_RATIO = 0.95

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

@Injectable()
export class LibraryService {
  constructor(private readonly prisma: PrismaService) {}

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
    const anime = await this.prisma.anime.findUnique({
      where: { id: animeId },
      select: { id: true },
    })
    if (!anime) throw new NotFoundException('Anime not found')

    const entry = await this.prisma.libraryEntry.upsert({
      where: { userId_animeId: { userId, animeId } },
      create: { userId, animeId, status },
      update: { status },
    })

    return {
      animeId: entry.animeId,
      status: entry.status,
      addedAt: entry.addedAt,
      updatedAt: entry.updatedAt,
    }
  }

  async remove(userId: string, animeId: string): Promise<DeleteLibraryEntryResult> {
    const result = await this.prisma.libraryEntry.deleteMany({
      where: { userId, animeId },
    })
    return { deleted: result.count > 0 }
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
    const episode = await this.prisma.episode.findUnique({
      where: { id: episodeId },
      select: { id: true, animeId: true, number: true },
    })
    if (!episode) throw new NotFoundException('Episode not found')

    const durationSec = Math.max(1, Math.round(input.durationSec))
    const positionSec = Math.min(durationSec, Math.max(0, Math.round(input.positionSec)))
    const completed = input.completed === true || positionSec / durationSec >= WATCHED_RATIO
    // Requests without a client timestamp keep last-write-wins semantics; only
    // timestamped writes are ordered against the stored client timestamp.
    const clientUpdatedAt = input.clientUpdatedAt ?? new Date()

    // Create only when the row is absent; never overwrite existing progress here.
    const created = await this.prisma.watchProgress.createMany({
      data: [
        {
          userId,
          episodeId,
          positionSec,
          durationSec,
          completed,
          clientUpdatedAt,
          updatedAt: new Date(),
        },
      ],
      skipDuplicates: true,
    })

    // The condition is evaluated atomically by the database, so a delayed
    // request cannot overwrite a newer stored write. Equal timestamps are
    // treated as a repeated write and are idempotent.
    const updated = await this.prisma.watchProgress.updateMany({
      where: {
        userId,
        episodeId,
        clientUpdatedAt: { lt: clientUpdatedAt },
      },
      data: { positionSec, durationSec, completed, clientUpdatedAt },
    })

    const progress = await this.prisma.watchProgress.findUniqueOrThrow({
      where: { userId_episodeId: { userId, episodeId } },
      select: {
        episodeId: true,
        positionSec: true,
        durationSec: true,
        completed: true,
        updatedAt: true,
      },
    })

    // Only a new row or an accepted write may auto-follow the anime. A stale
    // write must not resurrect an entry removed by DELETE /library/:animeId.
    if (created.count > 0 || updated.count > 0) {
      const autoDone =
        completed && (await this.isFinalEpisodeCompleted(episode.animeId, episode.number))
      await this.prisma.libraryEntry.upsert({
        where: { userId_animeId: { userId, animeId: episode.animeId } },
        create: {
          userId,
          animeId: episode.animeId,
          status: autoDone ? LibraryStatus.DONE : LibraryStatus.WATCHING,
        },
        update: autoDone ? { status: LibraryStatus.DONE } : {},
      })
    }

    return progress
  }

  private async isFinalEpisodeCompleted(animeId: string, episodeNumber: number): Promise<boolean> {
    const anime = await this.prisma.anime.findUnique({
      where: { id: animeId },
      select: { status: true, totalEpisodes: true },
    })
    if (!anime) return false
    if (anime.totalEpisodes != null && anime.totalEpisodes > 0) {
      return episodeNumber >= anime.totalEpisodes
    }
    if (anime.status !== AnimeStatus.FINISHED) return false
    const lastEpisode = await this.prisma.episode.aggregate({
      where: { animeId },
      _max: { number: true },
    })
    const maxNumber = lastEpisode._max.number
    return typeof maxNumber === 'number' && maxNumber > 0 && episodeNumber >= maxNumber
  }

  private isWatched(row: Pick<ProgressRow, 'positionSec' | 'durationSec' | 'completed'>): boolean {
    return (
      row.completed || (row.durationSec > 0 && row.positionSec / row.durationSec >= WATCHED_RATIO)
    )
  }

  private toProgressView(row: ProgressRow): ProgressView {
    return {
      episodeId: row.episodeId,
      positionSec: row.positionSec,
      durationSec: row.durationSec,
      completed: row.completed,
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
