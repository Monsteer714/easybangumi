import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import { Prisma, TaskState, type DownloadTask, type RssFeed, type RssItem } from '@prisma/client'
import { CatalogImportService } from '../catalog/catalog-import.service'
import {
  JOBS_PORT,
  rssSyncJobId,
  type JobsPort,
  type RssSyncJobInfo,
} from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'
import type {
  BindRssItemInput,
  ConfirmMatchInput,
  CreateFeedInput,
  CreateMagnetInput,
  RssItemListQuery,
  TaskListQuery,
  UpdateFeedInput,
} from './dto'
import { parseMagnet } from './magnet'
import {
  isTorrentStoppedState,
  QbittorrentService,
  type QbittorrentTorrent,
} from './qbittorrent.client'
import { assertPublicHttpUrl } from './rss.service'
import { parseRelease } from './release/parser'
import { releaseTitleCandidates } from './release/match'
import {
  animeSeason,
  episodeRangeReviewReason,
  resolveEpisodeNumber,
} from './release/episode'

export interface TaskItem extends DownloadTask {
  paused: boolean
}

export interface TaskListResult {
  items: TaskItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface TaskPauseResult {
  id: string
  paused: boolean
}

export interface DeleteResult {
  id: string
  deleted: true
}

export interface RssItemListResult {
  items: Array<{
    id: string
    feedId: string
    feedName: string
    title: string
    parsedTitle: string | null
    season: number | null
    episode: number | null
    state: string
    error: string | null
    matchConfidence: number | null
    animeId: string | null
    animeTitle: string | null
    animeSlug: string | null
    taskId: string | null
    taskState: string | null
    createdAt: Date
    updatedAt: Date
  }>
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface AcquisitionStats {
  total: number
  byState: Record<TaskState, number>
  feeds: { total: number; active: number }
}

export interface RssSyncEnqueueResult {
  jobId: string
  status: 'queued' | 'existing'
}

export interface RssItemBindResult {
  item: RssItem
  task: DownloadTask
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

function taskTitle(provided: string | undefined, displayName: string | null, infohash: string): string {
  const title = provided?.trim() || displayName?.trim()
  return title ? title.slice(0, 300) : `Magnet ${infohash.slice(0, 8)}`
}

@Injectable()
export class AcquisitionsService {
  private readonly logger = new Logger(AcquisitionsService.name)

  constructor(
    private readonly prisma: PrismaService,
    @Inject(JOBS_PORT) private readonly jobs: JobsPort,
    private readonly catalog: CatalogImportService,
    private readonly qbittorrent: QbittorrentService,
  ) {}

  async createMagnet(input: CreateMagnetInput): Promise<DownloadTask> {
    const magnet = parseMagnet(input.magnet)
    if (!magnet) {
      throw new BadRequestException(
        'Invalid magnet link; expected magnet:?xt=urn:btih:<infohash>',
      )
    }

    const existing = await this.prisma.downloadTask.findUnique({
      where: { infohash: magnet.infohash },
    })
    if (existing) {
      await this.resumeQueuedTask(existing)
      return existing
    }

    let task: DownloadTask
    try {
      task = await this.prisma.downloadTask.create({
        data: {
          infohash: magnet.infohash,
          title: taskTitle(input.title, magnet.displayName, magnet.infohash),
          magnet: input.magnet.trim(),
          state: 'QUEUED',
        },
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const raced = await this.prisma.downloadTask.findUnique({
          where: { infohash: magnet.infohash },
        })
        if (raced) {
          await this.resumeQueuedTask(raced)
          return raced
        }
      }
      throw error
    }

    await this.enqueueAcquire(task)
    return task
  }

  async listTasks(query: TaskListQuery): Promise<TaskListResult> {
    const page = Math.max(1, Math.trunc(query.page))
    const pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize)))
    const where: Prisma.DownloadTaskWhereInput = query.state ? { state: query.state } : {}

    const [items, total] = await Promise.all([
      this.prisma.downloadTask.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.downloadTask.count({ where }),
    ])

    const pausedHashes = await this.pausedHashes(items)
    return {
      items: items.map((task) => this.withPaused(task, pausedHashes)),
      total,
      page,
      pageSize,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    }
  }

  async getTask(id: string): Promise<TaskItem> {
    const task = await this.requireTask(id)
    const pausedHashes = await this.pausedHashes([task])
    return this.withPaused(task, pausedHashes)
  }

  async pauseTask(id: string): Promise<TaskPauseResult> {
    const task = await this.requireTask(id)
    const infohash = this.downloadingInfohash(task)
    const torrent = await this.requireTorrent(infohash)
    if (!isTorrentStoppedState(torrent.state)) {
      await this.qbittorrent.pauseTorrent(infohash)
    }
    return { id: task.id, paused: true }
  }

  async resumeTask(id: string): Promise<TaskPauseResult> {
    const task = await this.requireTask(id)
    const infohash = this.downloadingInfohash(task)
    const torrent = await this.requireTorrent(infohash)
    if (isTorrentStoppedState(torrent.state)) {
      await this.qbittorrent.resumeTorrent(infohash)
    }
    return { id: task.id, paused: false }
  }

  async retryTask(id: string): Promise<DownloadTask> {
    const task = await this.requireTask(id)
    if (task.state === 'QUEUED') {
      // Repair a task whose enqueue was lost between commit and Redis.
      await this.enqueueAcquire(task)
      return task
    }
    const retryable = new Set<TaskState>([
      TaskState.FAILED,
      TaskState.NEEDS_REVIEW,
      TaskState.SCRAPING,
      TaskState.DOWNLOADING,
      TaskState.TRANSCODING,
    ])
    if (!retryable.has(task.state)) {
      throw new ConflictException('Only failed, review, or stuck tasks can be retried')
    }

    const updated = await this.prisma.downloadTask.update({
      where: { id: task.id },
      data: {
        state: 'QUEUED',
        error: null,
        needsReview: task.needsReview,
        progress: 0,
      },
    })
    await this.enqueueAcquire(updated)
    return updated
  }

  async deleteTask(id: string): Promise<DeleteResult> {
    const task = await this.requireTask(id)
    // Deleting a live task would race the worker that keeps updating the row.
    if (task.state !== TaskState.FAILED && task.state !== TaskState.NEEDS_REVIEW) {
      throw new ConflictException(
        'Only failed or review tasks can be deleted; wait for the worker to finish this task',
      )
    }
    await this.removeTaskTorrent(task)
    await this.prisma.downloadTask.delete({ where: { id: task.id } })
    return { id: task.id, deleted: true }
  }

  async confirmMatch(taskId: string, input: ConfirmMatchInput): Promise<DownloadTask> {
    const task = await this.requireTask(taskId)
    if (!Number.isFinite(input.episodeNumber) || input.episodeNumber <= 0) {
      throw new BadRequestException('Episode number must be a positive number')
    }

    const anime = await this.prisma.anime.findUnique({
      where: { id: input.animeId },
      select: { id: true, titleCn: true, totalEpisodes: true },
    })
    if (!anime) throw new NotFoundException('Anime not found')

    const rangeReason = episodeRangeReviewReason(
      anime.titleCn,
      input.episodeNumber,
      anime.totalEpisodes,
    )
    if (rangeReason) throw new BadRequestException(rangeReason)

    const existing = await this.prisma.episode.findUnique({
      where: {
        animeId_number: {
          animeId: anime.id,
          number: input.episodeNumber,
        },
      },
      select: { id: true, number: true },
    })
    const episode =
      existing ?? (await this.catalog.ensureEpisode(anime.id, input.episodeNumber))

    const state: TaskState =
      task.fileName !== null || task.progress >= 100 || task.state === 'NEEDS_REVIEW'
        ? 'IDENTIFYING'
        : 'QUEUED'

    const updated = await this.prisma.downloadTask.update({
      where: { id: task.id },
      data: {
        animeId: anime.id,
        episodeId: episode.id,
        matchedEpisode: episode.number,
        matchConfidence: 1,
        matchSource: 'MANUAL',
        needsReview: false,
        error: null,
        state,
      },
    })
    await this.enqueueAcquire(updated)
    return updated
  }

  listFeeds(): Promise<RssFeed[]> {
    return this.prisma.rssFeed.findMany({ orderBy: { createdAt: 'desc' } })
  }

  async createFeed(input: CreateFeedInput): Promise<RssFeed> {
    const url = assertPublicHttpUrl(input.url, 'RSS feed URL').toString()
    if (input.animeId) await this.assertAnimeExists(input.animeId)
    try {
      return await this.prisma.rssFeed.create({
        data: {
          name: input.name.trim(),
          url,
          kind: input.animeId ? 'SINGLE' : input.kind,
          autoImport: input.autoImport,
          episodeOffset: input.episodeOffset,
          ...(input.animeId
            ? { anime: { connect: { id: input.animeId } } }
            : {}),
        },
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException('RSS feed already exists')
      }
      throw error
    }
  }

  async updateFeed(id: string, input: UpdateFeedInput): Promise<RssFeed> {
    const feed = await this.prisma.rssFeed.findUnique({ where: { id } })
    if (!feed) throw new NotFoundException('RSS feed not found')
    if (input.animeId) await this.assertAnimeExists(input.animeId)

    const data: Prisma.RssFeedUpdateInput = {}
    if (input.name !== undefined) data.name = input.name.trim()
    if (input.url !== undefined) {
      data.url = assertPublicHttpUrl(input.url, 'RSS feed URL').toString()
    }
    if (input.active !== undefined) data.active = input.active
    if (input.kind !== undefined) data.kind = input.kind
    if (input.autoImport !== undefined) data.autoImport = input.autoImport
    if (input.episodeOffset !== undefined) data.episodeOffset = input.episodeOffset
    if (input.animeId !== undefined) {
      if (input.animeId) {
        data.anime = { connect: { id: input.animeId } }
        if (input.kind === undefined) data.kind = 'SINGLE'
      } else {
        data.anime = { disconnect: true }
      }
    }

    try {
      return await this.prisma.rssFeed.update({ where: { id }, data })
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException('RSS feed already exists')
      }
      throw error
    }
  }

  async deleteFeed(id: string): Promise<DeleteResult> {
    const feed = await this.prisma.rssFeed.findUnique({ where: { id } })
    if (!feed) throw new NotFoundException('RSS feed not found')
    await this.prisma.rssFeed.delete({ where: { id } })
    return { id, deleted: true }
  }

  async syncFeed(feedId?: string, limit?: number): Promise<RssSyncEnqueueResult> {
    if (feedId) {
      const feed = await this.prisma.rssFeed.findUnique({
        where: { id: feedId },
        select: { id: true },
      })
      if (!feed) throw new NotFoundException('RSS feed not found')
    }
    const jobId = rssSyncJobId(feedId, limit)
    const existing = await this.jobs.getRssSyncJob(jobId)
    const queuedJobId = await this.jobs.enqueueRssSync(feedId, limit)
    const status =
      existing && existing.state !== 'completed' && existing.state !== 'failed'
        ? 'existing'
        : 'queued'
    return { jobId: queuedJobId, status }
  }

  async getRssSyncJob(jobId: string): Promise<RssSyncJobInfo> {
    const job = await this.jobs.getRssSyncJob(jobId)
    if (!job) throw new NotFoundException('RSS sync job not found')
    return job
  }

  async listRssItems(query: RssItemListQuery): Promise<RssItemListResult> {
    const page = Math.max(1, Math.trunc(query.page))
    const pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize)))
    const where: Prisma.RssItemWhereInput = query.state ? { state: query.state } : {}

    const [items, total] = await Promise.all([
      this.prisma.rssItem.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          feed: { select: { name: true } },
          task: { select: { state: true } },
        },
      }),
      this.prisma.rssItem.count({ where }),
    ])

    const animeIds = [
      ...new Set(items.map((item) => item.animeId).filter((id): id is string => Boolean(id))),
    ]
    const anime = animeIds.length
      ? await this.prisma.anime.findMany({
          where: { id: { in: animeIds } },
          select: { id: true, titleCn: true, slug: true },
        })
      : []
    const animeById = new Map(anime.map((entry) => [entry.id, entry]))

    return {
      items: items.map((item) => {
        const local = item.animeId ? animeById.get(item.animeId) : null
        return {
          id: item.id,
          feedId: item.feedId,
          feedName: item.feed.name,
          title: item.title,
          parsedTitle: item.parsedTitle,
          season: item.season,
          episode: item.episode,
          state: item.state,
          error: item.error,
          matchConfidence: item.matchConfidence,
          animeId: item.animeId,
          animeTitle: local?.titleCn ?? null,
          animeSlug: local?.slug ?? null,
          taskId: item.taskId,
          taskState: item.task?.state ?? null,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        }
      }),
      total,
      page,
      pageSize,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    }
  }

  async bindRssItem(id: string, input: BindRssItemInput): Promise<RssItemBindResult> {
    const item = await this.prisma.rssItem.findUnique({ where: { id } })
    if (!item) throw new NotFoundException('RSS item not found')

    const anime = await this.prisma.anime.findUnique({
      where: { id: input.animeId },
      select: {
        id: true,
        titleCn: true,
        titleJa: true,
        titleRomaji: true,
        episodeOffset: true,
        totalEpisodes: true,
      },
    })
    if (!anime) throw new NotFoundException('Anime not found')

    const explicitEpisode = input.episodeNumber != null
    const feed =
      !explicitEpisode && item.episode != null
        ? await this.prisma.rssFeed.findUnique({
            where: { id: item.feedId },
            select: { episodeOffset: true },
          })
        : null
    const episodeNumber = explicitEpisode
      ? input.episodeNumber
      : item.episode != null
        ? resolveEpisodeNumber(
            item.episode,
            item.season,
            animeSeason([anime.titleCn, anime.titleJa, anime.titleRomaji]),
            anime.totalEpisodes,
            feed?.episodeOffset ?? 0,
            anime.episodeOffset,
          )
        : null
    if (episodeNumber == null || !Number.isFinite(episodeNumber) || episodeNumber <= 0) {
      throw new BadRequestException('A positive episode number is required')
    }
    const rememberedOffset =
      input.rememberOffset && explicitEpisode && item.episode != null
        ? episodeNumber - item.episode
        : null
    if (rememberedOffset != null && rememberedOffset > 0) {
      throw new BadRequestException(
        'A positive episode offset is not supported; bind the episode without remembering it',
      )
    }

    const magnet = parseMagnet(item.enclosureUrl)
    const existing = magnet
      ? await this.prisma.downloadTask.findUnique({ where: { infohash: magnet.infohash } })
      : await this.prisma.downloadTask.findUnique({
          where: { sourceUrl: item.enclosureUrl },
        })
    if (existing?.animeId && existing.animeId !== input.animeId) {
      throw new ConflictException('This torrent is already bound to another anime')
    }

    const episode = await this.catalog.ensureEpisode(input.animeId, episodeNumber)
    if (input.rememberOffset && explicitEpisode && item.episode != null) {
      await this.rememberEpisodeOffset(
        input.animeId,
        item.episode,
        episodeNumber,
        item.title,
        item.parsedTitle,
      )
    }

    let task: DownloadTask
    if (existing) {
      task = await this.prisma.downloadTask.update({
        where: { id: existing.id },
        data: {
          animeId: input.animeId,
          episodeId: episode.id,
          matchedEpisode: episodeNumber,
          matchConfidence: 1,
          matchSource: 'RSS_BOUND',
          needsReview: false,
          error: null,
        },
      })
      if (task.state === 'QUEUED' || task.state === 'FAILED') {
        await this.enqueueAcquire(task)
      }
    } else {
      try {
        task = await this.prisma.downloadTask.create({
          data: {
            title: item.title,
            magnet: magnet ? item.enclosureUrl : null,
            sourceUrl: magnet ? null : item.enclosureUrl,
            infohash: magnet?.infohash ?? null,
            animeId: input.animeId,
            episodeId: episode.id,
            matchedEpisode: episodeNumber,
            matchConfidence: 1,
            matchSource: 'RSS_BOUND',
            needsReview: false,
            state: 'QUEUED',
          },
        })
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        const raced = magnet
          ? await this.prisma.downloadTask.findUnique({
              where: { infohash: magnet.infohash },
            })
          : await this.prisma.downloadTask.findUnique({
              where: { sourceUrl: item.enclosureUrl },
            })
        if (!raced) throw error
        task = raced
      }
      await this.enqueueAcquire(task)
    }

    const updated = await this.prisma.rssItem.update({
      where: { id: item.id },
      data: {
        animeId: input.animeId,
        episodeId: episode.id,
        taskId: task.id,
        state: 'TASK_CREATED',
        matchConfidence: 1,
        error: null,
      },
    })
    return { item: updated, task }
  }

  private async rememberEpisodeOffset(
    animeId: string,
    sourceEpisode: number,
    targetEpisode: number,
    releaseTitle: string,
    parsedTitle: string | null,
  ): Promise<void> {
    const offset = targetEpisode - sourceEpisode
    if (offset > 0) {
      throw new BadRequestException(
        'A positive episode offset is not supported; bind the episode without remembering it',
      )
    }
    const parsed = parseRelease(releaseTitle)
    const aliases = parsed ? releaseTitleCandidates(parsed).map((entry) => entry.title) : []
    if (parsedTitle) aliases.push(parsedTitle)
    await this.catalog.addAliases(animeId, aliases, 'RSS')
    await this.prisma.anime.update({
      where: { id: animeId },
      data: { episodeOffset: offset },
    })
  }

  async ignoreRssItem(id: string): Promise<DeleteResult> {
    const item = await this.prisma.rssItem.findUnique({ where: { id } })
    if (!item) throw new NotFoundException('RSS item not found')
    if (item.state === 'TASK_CREATED') {
      throw new ConflictException('A task already exists for this RSS item')
    }
    await this.prisma.rssItem.delete({ where: { id } })
    return { id, deleted: true }
  }

  async stats(): Promise<AcquisitionStats> {
    const [grouped, feedTotal, feedActive] = await Promise.all([
      this.prisma.downloadTask.groupBy({
        by: ['state'],
        _count: { _all: true },
      }),
      this.prisma.rssFeed.count(),
      this.prisma.rssFeed.count({ where: { active: true } }),
    ])

    const byState: Record<TaskState, number> = {
      QUEUED: 0,
      SCRAPING: 0,
      DOWNLOADING: 0,
      IDENTIFYING: 0,
      TRANSCODING: 0,
      SEEDING: 0,
      READY: 0,
      FAILED: 0,
      NEEDS_REVIEW: 0,
    }

    let total = 0
    for (const group of grouped) {
      byState[group.state] = group._count._all
      total += group._count._all
    }

    return {
      total,
      byState,
      feeds: { total: feedTotal, active: feedActive },
    }
  }

  private async requireTask(id: string): Promise<DownloadTask> {
    const task = await this.prisma.downloadTask.findUnique({ where: { id } })
    if (!task) throw new NotFoundException('Download task not found')
    return task
  }

  /**
   * Pause state lives in qBittorrent, not the database. A failed or disabled
   * integration must not break the admin list, so lookup errors degrade to
   * "not paused" and are logged.
   */
  private async pausedHashes(tasks: DownloadTask[]): Promise<Set<string>> {
    const hashes = [
      ...new Set(
        tasks
          .map((task) => task.infohash)
          .filter((hash): hash is string => Boolean(hash)),
      ),
    ]
    if (hashes.length === 0 || !this.qbittorrent.isEnabled()) return new Set()

    try {
      const torrents = await this.qbittorrent.listTorrents({ hashes })
      return new Set(
        torrents
          .filter((torrent) => isTorrentStoppedState(torrent.state))
          .map((torrent) => torrent.hash.toLowerCase()),
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`Could not read qBittorrent pause state: ${message}`)
      return new Set()
    }
  }

  private withPaused(task: DownloadTask, pausedHashes: Set<string>): TaskItem {
    const paused =
      task.state === TaskState.DOWNLOADING && task.infohash
        ? pausedHashes.has(task.infohash.toLowerCase())
        : false
    return { ...task, paused }
  }

  private downloadingInfohash(task: DownloadTask): string {
    if (task.state !== TaskState.DOWNLOADING) {
      throw new ConflictException(
        'Only a downloading task can be paused or resumed',
      )
    }
    if (!task.infohash) {
      throw new ConflictException('Task has no torrent infohash yet')
    }
    return task.infohash
  }

  private async requireTorrent(infohash: string): Promise<QbittorrentTorrent> {
    try {
      return await this.qbittorrent.getTorrent(infohash)
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new ConflictException('Torrent is no longer present in qBittorrent')
      }
      throw error
    }
  }

  private async removeTaskTorrent(task: DownloadTask): Promise<void> {
    if (!task.infohash || !this.qbittorrent.isEnabled()) return
    try {
      await this.qbittorrent.deleteTorrent(task.infohash, false)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(
        `Could not remove qBittorrent torrent for task ${task.id}: ${message}`,
      )
    }
  }

  private async assertAnimeExists(animeId: string): Promise<void> {
    const anime = await this.prisma.anime.findUnique({
      where: { id: animeId },
      select: { id: true },
    })
    if (!anime) throw new NotFoundException('Anime not found')
  }

  private async resumeQueuedTask(task: DownloadTask): Promise<void> {
    if (task.state === 'QUEUED') await this.enqueueAcquire(task)
  }

  private async enqueueAcquire(task: DownloadTask): Promise<void> {
    try {
      await this.jobs.enqueueAcquire(task.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to enqueue acquisition job'
      await this.prisma.downloadTask
        .update({
          where: { id: task.id },
          data: { state: 'FAILED', error: message.slice(0, 500) },
        })
        .catch(() => undefined)
      throw new InternalServerErrorException('Failed to enqueue acquisition job')
    }
  }
}
