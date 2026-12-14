import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common'
import { Prisma, TaskState, type DownloadTask, type RssFeed, type RssItem } from '@prisma/client'
import { CatalogImportService } from '../catalog/catalog-import.service'
import { mapWithConcurrency } from '../common/concurrency'
import {
  JOBS_PORT,
  rssSyncJobId,
  type JobsPort,
  type RssSyncJobInfo,
} from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'
import type {
  BatchTaskAction,
  BatchTaskErrorCode,
  BatchTaskResult,
  BatchTaskResultSet,
} from './batch-tasks'
import type {
  BatchTasksInput,
  BindRssItemInput,
  ConfirmMatchInput,
  CreateFeedInput,
  CreateMagnetInput,
  RssItemListQuery,
  TaskListQuery,
  UpdateFeedInput,
} from './dto'
import { parseMagnet } from './magnet'
import { QbSnapshotService, type QbSnapshot } from './qb-snapshot.service'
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

export type DownloadState =
  | 'downloading'
  | 'queued'
  | 'stalled'
  | 'paused'
  | 'seeding'
  | 'checking'
  | 'error'
  | 'unknown'

export interface DownloadSummary {
  total: number
  downloading: number
  queued: number
  stalled: number
  paused: number
  seeding: number
  checking: number
  error: number
  unknown: number
  stale: boolean
}

export interface TaskItem extends DownloadTask {
  paused: boolean
  downloadState: DownloadState | null
  downloadProgress: number | null
  downloadSpeedBps: number | null
  downloadEtaSec: number | null
  torrentState: string | null
  downloadStale: boolean
}

export interface TaskListResult {
  items: TaskItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  downloads: DownloadSummary
}

export interface TaskPauseResult {
  id: string
  paused: boolean
}

export interface DeleteResult {
  id: string
  deleted: true
}

const DOWNLOADING_QB_STATES = new Set(['downloading', 'forcedDL'])
const QUEUED_QB_STATES = new Set(['queuedDL'])
const STALLED_QB_STATES = new Set(['stalledDL'])
const SEEDING_QB_STATES = new Set(['uploading', 'forcedUP', 'stalledUP', 'queuedUP'])
const CHECKING_QB_STATES = new Set([
  'checkingDL',
  'checkingUP',
  'checkingResumeData',
  'allocating',
  'metaDL',
])
const ERROR_QB_STATES = new Set(['error', 'missingFiles'])

const BATCH_ITEM_CONCURRENCY = 3
const BATCH_ALREADY_STARTED_STATES: ReadonlySet<TaskState> = new Set([
  TaskState.SCRAPING,
  TaskState.DOWNLOADING,
  TaskState.IDENTIFYING,
  TaskState.TRANSCODING,
  TaskState.SEEDING,
  TaskState.READY,
])
const BATCH_RETRYABLE_STATES: ReadonlySet<TaskState> = new Set([
  TaskState.FAILED,
  TaskState.NEEDS_REVIEW,
])

const BATCH_ERROR_MESSAGES: Record<BatchTaskErrorCode, string> = {
  NOT_FOUND: 'Download task not found',
  NO_TORRENT: 'Torrent is no longer present in qBittorrent',
  INVALID_STATE: 'Task state does not allow this action',
  QB_FAILED: 'Could not update the torrent in qBittorrent',
  INTERNAL: 'Unexpected server error',
}
const BATCH_DELETE_QB_FAILED_MESSAGE = 'Could not remove the torrent from qBittorrent'

function isQbittorrentFailure(error: unknown): boolean {
  return (
    error instanceof BadGatewayException ||
    error instanceof BadRequestException ||
    error instanceof GatewayTimeoutException ||
    error instanceof ServiceUnavailableException ||
    error instanceof UnauthorizedException
  )
}

export function mapQbDownloadState(state: string | null | undefined): DownloadState | null {
  if (!state) return null
  if (DOWNLOADING_QB_STATES.has(state)) return 'downloading'
  if (QUEUED_QB_STATES.has(state)) return 'queued'
  if (STALLED_QB_STATES.has(state)) return 'stalled'
  if (isTorrentStoppedState(state)) return 'paused'
  if (SEEDING_QB_STATES.has(state)) return 'seeding'
  if (CHECKING_QB_STATES.has(state)) return 'checking'
  if (ERROR_QB_STATES.has(state)) return 'error'
  return 'unknown'
}

function emptyDownloadSummary(stale = true): DownloadSummary {
  return {
    total: 0,
    downloading: 0,
    queued: 0,
    stalled: 0,
    paused: 0,
    seeding: 0,
    checking: 0,
    error: 0,
    unknown: 0,
    stale,
  }
}

function roundDownloadProgress(progress: number): number {
  return Math.round(Math.max(0, Math.min(1, progress)) * 1000) / 10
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
    private readonly qbSnapshot: QbSnapshotService,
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

    const [items, total, snapshot] = await Promise.all([
      this.prisma.downloadTask.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.downloadTask.count({ where }),
      this.qbSnapshot.getSnapshot(),
    ])
    const torrentByHash = this.torrentByHash(snapshot)

    return {
      items: items.map((task) => this.withDownload(task, snapshot, torrentByHash)),
      total,
      page,
      pageSize,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      downloads: await this.downloadSummary(snapshot),
    }
  }

  async getTask(id: string): Promise<TaskItem> {
    const task = await this.requireTask(id)
    const snapshot = await this.qbSnapshot.getSnapshot()
    return this.withDownload(task, snapshot, this.torrentByHash(snapshot))
  }

  async batchTasks(input: BatchTasksInput): Promise<BatchTaskResultSet> {
    const ids = [...new Set(input.ids)]
    const results = await mapWithConcurrency(ids, BATCH_ITEM_CONCURRENCY, (id) =>
      this.runBatchItem(input.action, id),
    )
    const succeeded = results.filter((result) => result.ok).length
    const failed = results.length - succeeded
    this.logger.log(
      `Batch ${input.action}: requested=${results.length} succeeded=${succeeded} failed=${failed}`,
    )
    return {
      action: input.action,
      requested: results.length,
      succeeded,
      failed,
      results,
    }
  }

  private async runBatchItem(
    action: BatchTaskAction,
    id: string,
  ): Promise<BatchTaskResult> {
    try {
      switch (action) {
        case 'pause':
          return await this.batchPause(id)
        case 'resume':
          return await this.batchResume(id)
        case 'start':
          return await this.batchStart(id)
        case 'retry':
          return await this.batchRetry(id)
        case 'delete':
          return await this.batchDelete(id)
        default:
          return this.batchFailure(id, action, 'INTERNAL')
      }
    } catch (error) {
      if (error instanceof NotFoundException) {
        return this.batchFailure(id, action, 'NOT_FOUND')
      }
      if (error instanceof ConflictException) {
        return this.batchFailure(
          id,
          action,
          action === 'pause' || action === 'resume' ? 'NO_TORRENT' : 'INVALID_STATE',
        )
      }
      if (isQbittorrentFailure(error)) {
        return this.batchFailure(id, action, 'QB_FAILED')
      }
      return this.batchFailure(id, action, 'INTERNAL')
    }
  }

  private async batchPause(id: string): Promise<BatchTaskResult> {
    const action: BatchTaskAction = 'pause'
    const task = await this.prisma.downloadTask.findUnique({ where: { id } })
    if (!task) return this.batchFailure(id, action, 'NOT_FOUND')
    if (!task.infohash) return this.batchFailure(id, action, 'NO_TORRENT')

    let torrent: QbittorrentTorrent
    try {
      torrent = await this.qbittorrent.getTorrent(task.infohash)
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) {
        return this.batchFailure(id, action, 'NO_TORRENT')
      }
      return this.batchUnexpected(id, action, error)
    }
    if (isTorrentStoppedState(torrent.state)) {
      return { id, action, ok: true, paused: true, alreadyDone: true }
    }

    try {
      await this.qbittorrent.pauseTorrent(task.infohash)
    } catch (error) {
      return this.batchUnexpected(id, action, error)
    }
    return { id, action, ok: true, paused: true }
  }

  private async batchResume(id: string): Promise<BatchTaskResult> {
    const action: BatchTaskAction = 'resume'
    const task = await this.prisma.downloadTask.findUnique({ where: { id } })
    if (!task) return this.batchFailure(id, action, 'NOT_FOUND')
    if (!task.infohash) return this.batchFailure(id, action, 'NO_TORRENT')

    let torrent: QbittorrentTorrent
    try {
      torrent = await this.qbittorrent.getTorrent(task.infohash)
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) {
        return this.batchFailure(id, action, 'NO_TORRENT')
      }
      return this.batchUnexpected(id, action, error)
    }
    if (!isTorrentStoppedState(torrent.state)) {
      return { id, action, ok: true, paused: false, alreadyDone: true }
    }

    try {
      await this.qbittorrent.resumeTorrent(task.infohash)
    } catch (error) {
      return this.batchUnexpected(id, action, error)
    }
    return { id, action, ok: true, paused: false }
  }

  private async batchStart(id: string): Promise<BatchTaskResult> {
    const action: BatchTaskAction = 'start'
    const task = await this.prisma.downloadTask.findUnique({ where: { id } })
    if (!task) return this.batchFailure(id, action, 'NOT_FOUND')

    if (task.state === TaskState.QUEUED) {
      try {
        await this.jobs.clearTaskCancellation(task.id)
        await this.enqueueAcquire(task)
      } catch {
        return this.batchFailure(id, action, 'INTERNAL')
      }
      return { id, action, ok: true, state: TaskState.QUEUED }
    }
    if (BATCH_ALREADY_STARTED_STATES.has(task.state)) {
      return { id, action, ok: true, state: task.state, alreadyDone: true }
    }
    return this.batchFailure(id, action, 'INVALID_STATE')
  }

  private async batchRetry(id: string): Promise<BatchTaskResult> {
    const action: BatchTaskAction = 'retry'
    const task = await this.prisma.downloadTask.findUnique({ where: { id } })
    if (!task) return this.batchFailure(id, action, 'NOT_FOUND')

    if (task.state === TaskState.QUEUED) {
      try {
        await this.jobs.clearTaskCancellation(task.id)
        await this.enqueueAcquire(task)
      } catch {
        return this.batchFailure(id, action, 'INTERNAL')
      }
      return { id, action, ok: true, state: TaskState.QUEUED, alreadyDone: true }
    }
    if (!BATCH_RETRYABLE_STATES.has(task.state)) {
      return this.batchFailure(id, action, 'INVALID_STATE')
    }

    try {
      await this.jobs.clearTaskCancellation(task.id)
      const updated = await this.prisma.downloadTask.update({
        where: { id: task.id },
        data: {
          state: TaskState.QUEUED,
          progress: 0,
          error: null,
          needsReview: task.needsReview,
        },
      })
      await this.enqueueAcquire(updated)
    } catch {
      return this.batchFailure(id, action, 'INTERNAL')
    }
    return { id, action, ok: true, state: TaskState.QUEUED }
  }

  private async batchDelete(id: string): Promise<BatchTaskResult> {
    const action: BatchTaskAction = 'delete'
    const task = await this.prisma.downloadTask.findUnique({ where: { id } })
    if (!task) {
      return { id, action, ok: true, deleted: true, alreadyDone: true }
    }

    try {
      await this.deleteTaskRecord(task, false)
    } catch (error) {
      if (isQbittorrentFailure(error)) {
        return {
          id,
          action,
          ok: false,
          code: 'QB_FAILED',
          message: BATCH_DELETE_QB_FAILED_MESSAGE,
        }
      }
      return this.batchFailure(id, action, 'INTERNAL')
    }
    return { id, action, ok: true, deleted: true }
  }

  private batchFailure(
    id: string,
    action: BatchTaskAction,
    code: BatchTaskErrorCode,
  ): BatchTaskResult {
    return { id, action, ok: false, code, message: BATCH_ERROR_MESSAGES[code] }
  }

  private batchUnexpected(
    id: string,
    action: BatchTaskAction,
    error: unknown,
  ): BatchTaskResult {
    if (isQbittorrentFailure(error)) {
      return this.batchFailure(id, action, 'QB_FAILED')
    }
    return this.batchFailure(id, action, 'INTERNAL')
  }

  async pauseTask(id: string): Promise<TaskPauseResult> {
    const task = await this.requireTask(id)
    const infohash = this.taskInfohash(task)
    const torrent = await this.requireTorrent(infohash)
    if (!isTorrentStoppedState(torrent.state)) {
      await this.qbittorrent.pauseTorrent(infohash)
    }
    return { id: task.id, paused: true }
  }

  async resumeTask(id: string): Promise<TaskPauseResult> {
    const task = await this.requireTask(id)
    const infohash = this.taskInfohash(task)
    const torrent = await this.requireTorrent(infohash)
    if (isTorrentStoppedState(torrent.state)) {
      await this.qbittorrent.resumeTorrent(infohash)
    }
    return { id: task.id, paused: false }
  }

  async retryTask(id: string): Promise<DownloadTask> {
    const task = await this.requireTask(id)
    await this.jobs.clearTaskCancellation(task.id)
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
    await this.deleteTaskRecord(task)
    return { id: task.id, deleted: true }
  }

  private async deleteTaskRecord(
    task: DownloadTask,
    logQbFailure = true,
  ): Promise<void> {
    await this.jobs.cancelTask(task.id)
    try {
      await this.removeTaskTorrentOrThrow(task, logQbFailure)
    } catch (error) {
      // The task is kept, so it must resume normal lifecycle handling.
      await this.jobs.clearTaskCancellation(task.id)
      await this.resumeQueuedTask(task)
      throw error
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.rssItem.updateMany({
        where: { taskId: task.id },
        data: {
          state: 'IGNORED',
          taskId: null,
          error: 'Task deleted by admin',
        },
      })
      await tx.downloadTask.delete({ where: { id: task.id } })
    })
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
    await this.prisma.rssItem.update({
      where: { id },
      data: {
        state: 'IGNORED',
        taskId: null,
        error: 'Ignored by admin',
      },
    })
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

  private torrentByHash(snapshot: QbSnapshot): Map<string, QbittorrentTorrent> {
    return new Map(
      snapshot.torrents.map((torrent) => [torrent.hash.toLowerCase(), torrent]),
    )
  }

  private withDownload(
    task: DownloadTask,
    snapshot: QbSnapshot,
    torrentByHash: Map<string, QbittorrentTorrent>,
  ): TaskItem {
    const downloadPhase =
      task.state === TaskState.QUEUED ||
      task.state === TaskState.DOWNLOADING ||
      task.state === TaskState.SEEDING
    const torrent =
      downloadPhase && task.infohash
        ? torrentByHash.get(task.infohash.toLowerCase())
        : undefined
    const downloadState = mapQbDownloadState(torrent?.state)
    const downloadStale =
      downloadPhase && Boolean(task.infohash) && (snapshot.stale || !torrent)
    return {
      ...task,
      paused: downloadState === 'paused',
      downloadState,
      downloadProgress: torrent ? roundDownloadProgress(torrent.progress) : null,
      downloadSpeedBps: torrent ? Math.max(0, Math.round(torrent.dlspeed)) : null,
      downloadEtaSec:
        torrent && torrent.eta > 0 && torrent.eta < 86_400 ? torrent.eta : null,
      torrentState: torrent?.state ?? null,
      downloadStale,
    }
  }

  private async downloadSummary(snapshot: QbSnapshot): Promise<DownloadSummary> {
    if (snapshot.stale) return emptyDownloadSummary(true)

    const tasks = await this.prisma.downloadTask.findMany({
      where: { infohash: { not: null } },
      select: { infohash: true },
    })
    const torrentByHash = this.torrentByHash(snapshot)
    const summary = emptyDownloadSummary(false)
    summary.total = tasks.length
    for (const task of tasks) {
      const torrent = task.infohash
        ? torrentByHash.get(task.infohash.toLowerCase())
        : undefined
      const state = mapQbDownloadState(torrent?.state) ?? 'unknown'
      summary[state] += 1
    }
    return summary
  }

  private taskInfohash(task: DownloadTask): string {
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

  private async removeTaskTorrentOrThrow(
    task: DownloadTask,
    logFailure = true,
  ): Promise<void> {
    if (!task.infohash || !this.qbittorrent.isEnabled()) return
    try {
      await this.qbittorrent.deleteTorrent(task.infohash, false)
    } catch (error) {
      if (error instanceof NotFoundException) return
      const message = error instanceof Error ? error.message : String(error)
      if (logFailure) {
        this.logger.warn(
          `Could not remove qBittorrent torrent for task ${task.id}: ${message}`,
        )
      }
      throw new BadGatewayException(
        'Could not remove the torrent from qBittorrent; the task was kept. Retry the deletion.',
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
