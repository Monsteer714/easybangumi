import { stat } from 'node:fs/promises'
import path from 'node:path'
import { Injectable, Logger } from '@nestjs/common'
import { TaskState } from '@prisma/client'
import { QbittorrentService, isTorrentStoppedState, type QbittorrentFile, type QbittorrentTorrent } from '../acquisitions/qbittorrent.client'
import { IdentifyService } from '../acquisitions/identify.service'
import { matchReleaseWithFallback } from '../acquisitions/release/match'
import { parseRelease } from '../acquisitions/release/parser'
import { admitRelease } from '../acquisitions/release/policy'
import { RssService, type RssSyncSummary } from '../acquisitions/rss.service'
import { CatalogImportService } from '../catalog/catalog-import.service'
import { env } from '../common/env'
import { taskStalledError, taskTimeoutError } from '../common/task-errors'
import { JobsService } from '../jobs/jobs.service'
import { TranscodeService } from '../media/transcode.service'
import { PrismaService } from '../prisma/prisma.service'
import { selectTaskTorrent, taskIdFromTorrent, taskTorrentTag } from './torrent-match'

const VIDEO_EXTENSION = /\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts)$/i
const DOWNLOAD_POLL_MS = 5_000
const DOWNLOAD_MAX_MS = env.DOWNLOAD_MAX_MS
const DOWNLOAD_NO_SEED_MS = env.DOWNLOAD_NO_SEED_MS
const DOWNLOAD_STALL_MS = env.DOWNLOAD_STALL_MS
const DOWNLOAD_STALL_MIN_PROGRESS = env.DOWNLOAD_STALL_MIN_PROGRESS
const TORRENT_APPEAR_MS = 5 * 60_000
const AUTO_MATCH_THRESHOLD = 0.8
const REQUEUE_LIMIT = 1_000
const STALE_SCRAPING_MS = 10 * 60_000
const STALE_DOWNLOADING_MS = 15 * 60_000
const STALE_TRANSCODING_MS = 6 * 60 * 60_000

/**
 * States that already have in-flight work, or no further automatic work.
 * IDENTIFYING is deliberately excluded: manual confirmation uses it as the
 * signal to run identification/transcoding again.
 */
const BLOCKED_ACQUIRE_STATES: ReadonlySet<TaskState> = new Set([
  TaskState.SCRAPING,
  TaskState.DOWNLOADING,
  TaskState.TRANSCODING,
  TaskState.SEEDING,
  TaskState.READY,
  TaskState.NEEDS_REVIEW,
])

const STARTABLE_TRANSCODE_STATES: TaskState[] = [
  TaskState.QUEUED,
  TaskState.SCRAPING,
  TaskState.DOWNLOADING,
  TaskState.FAILED,
  TaskState.IDENTIFYING,
]

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function isTorrentComplete(torrent: QbittorrentTorrent): boolean {
  if (torrent.progress >= 0.9999) return true
  return [
    'uploading',
    'pausedUP',
    'stoppedUP',
    'queuedUP',
    'stalledUP',
    'forcedUP',
  ].includes(torrent.state)
}

/**
 * qBittorrent is holding this torrent for an active slot, running an internal
 * check, or the user stopped it. None of these are evidence of a dead download.
 */
const WAITING_TORRENT_STATES: ReadonlySet<string> = new Set([
  'queuedDL',
  'queuedUP',
  'checkingDL',
  'checkingUP',
  'checkingResumeData',
  'allocating',
])

function isTorrentInactive(state: string | undefined): boolean {
  return (
    isTorrentStoppedState(state) ||
    (state !== undefined && WAITING_TORRENT_STATES.has(state))
  )
}

interface DownloadStallStats {
  progress: number
  dlspeed: number
  num_seeds: number
  num_complete?: number
  state?: string
}

export function downloadStallReason(
  stats: DownloadStallStats,
  noProgressMs: number,
  noSeedMs = DOWNLOAD_NO_SEED_MS,
  stallMs = DOWNLOAD_STALL_MS,
  minProgress = DOWNLOAD_STALL_MIN_PROGRESS,
): string | null {
  if (stats.progress >= 0.9999) return null
  if (isTorrentInactive(stats.state)) return null
  if (stats.dlspeed > 0) return null

  const progressPercent = Math.max(
    0,
    Math.min(100, Math.floor(stats.progress * 100)),
  )
  // Once a release has downloaded a meaningful part, leave it alone: failing
  // it risks losing progress and causing a hit-and-run. Slow is not dead.
  if (progressPercent >= minProgress) return null

  if (
    stats.num_seeds === 0 &&
    (stats.num_complete ?? 0) === 0 &&
    noProgressMs >= noSeedMs
  ) {
    return `No seeds after ${Math.round(noSeedMs / 60_000)} minutes (progress ${progressPercent}%)`
  }
  if (noProgressMs >= stallMs) {
    return `No progress for ${Math.round(stallMs / 60_000)} minutes (progress ${progressPercent}%)`
  }
  return null
}

function chooseVideoFile(files: QbittorrentFile[]): QbittorrentFile | null {
  return (
    files
      .filter((file) => VIDEO_EXTENSION.test(file.name) && !/(?:^|\/)(?:sample|trailer)\b/i.test(file.name))
      .filter((file) => file.progress >= 0.999)
      .sort((left, right) => right.size - left.size)[0] ?? null
  )
}

function truncate(value: string, max = 1_000): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

function errorMessage(error: unknown): string {
  return truncate(error instanceof Error ? error.message : String(error))
}

@Injectable()
export class PipelineService {
  private readonly logger = new Logger(PipelineService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly qbittorrent: QbittorrentService,
    private readonly identify: IdentifyService,
    private readonly catalog: CatalogImportService,
    private readonly transcode: TranscodeService,
    private readonly rss: RssService,
    private readonly jobs: JobsService,
  ) {}

  async processAcquire(taskId: string): Promise<void> {
    const task = await this.prisma.downloadTask.findUnique({ where: { id: taskId } })
    if (!task || BLOCKED_ACQUIRE_STATES.has(task.state)) return

    // A manual scrape confirmation can arrive before or after the download.
    if (!task.needsReview && task.animeId && task.episodeId && task.savePath) {
      await this.startTranscode(task.id, task.episodeId, task.savePath)
      return
    }

    if (!this.qbittorrent.isEnabled()) {
      await this.failTask(task.id, 'qBittorrent is not configured; set QBITTORRENT_PASSWORD')
      return
    }

    const source = task.magnet ?? task.sourceUrl
    if (!source) {
      await this.failTask(task.id, 'Task has no magnet or source URL')
      return
    }

    // Claim the task atomically so a duplicated or retried delivery cannot
    // start a second download while the first one is still running.
    const claimed = await this.prisma.downloadTask.updateMany({
      where: {
        id: task.id,
        state: { in: [TaskState.QUEUED, TaskState.FAILED, TaskState.IDENTIFYING] },
      },
      data: { state: TaskState.SCRAPING, error: null },
    })
    if (claimed.count === 0) return

    try {
      // A retry/reconciliation may run after the torrent was already added.
      // qBittorrent rejects a duplicate add with "Fails.", so look it up first
      // and treat a duplicate rejection as success only when the torrent is
      // now present.
      const existing = await this.findExistingTorrent(task.id, task.infohash)
      if (!existing) {
        try {
          await this.qbittorrent.addTorrent(source, undefined, undefined, taskTorrentTag(task.id))
        } catch (error) {
          const afterAdd = await this.findExistingTorrent(task.id, task.infohash)
          if (!afterAdd) throw error
        }
      }
      const torrent = await this.waitForTorrent(task.id, task.infohash)
      if (!torrent) return
      const files = await this.qbittorrent.getFiles(torrent.hash)
      const video = chooseVideoFile(files)
      if (!video) {
        await this.failTask(task.id, 'Download finished but no video file was found')
        return
      }

      const sourcePath = path.resolve(torrent.save_path, video.name)
      const downloadRoot = path.resolve(process.env.DOWNLOAD_ROOT ?? '/downloads')
      const relativeSource = path.relative(downloadRoot, sourcePath)
      if (
        relativeSource.length === 0 ||
        relativeSource.startsWith('..') ||
        path.isAbsolute(relativeSource)
      ) {
        await this.failTask(task.id, 'Downloaded file is outside the download root')
        return
      }
      const fileStat = await stat(sourcePath).catch(() => null)
      if (!fileStat?.isFile()) {
        await this.failTask(task.id, 'Downloaded video file is missing on disk')
        return
      }

      // RSS-acquired tasks are already bound to an anime and episode. Trust
      // that binding instead of re-running heuristic identification, which
      // could silently move the download to a different title.
      if (task.matchSource === 'RSS_BOUND' && task.animeId && task.episodeId) {
        const episode = await this.prisma.episode.findUnique({
          where: { id: task.episodeId },
          select: { id: true, animeId: true, number: true },
        })
        if (!episode || episode.animeId !== task.animeId) {
          await this.failTask(task.id, 'The RSS binding points to a missing episode')
          return
        }
        await this.prisma.downloadTask.update({
          where: { id: task.id },
          data: {
            fileName: video.name,
            savePath: sourcePath,
            matchedEpisode: episode.number,
            matchConfidence: 1,
            needsReview: false,
            error: null,
          },
        })
        await this.startTranscode(task.id, episode.id, sourcePath)
        return
      }

      const fallbackTitle = task.title.startsWith('Magnet ') ? undefined : task.title
      const match = await this.identify.identify(video.name, {
        // A review retry must re-identify without biasing the search toward
        // the tentative match that a human has not confirmed yet.
        animeId: task.needsReview ? undefined : task.animeId ?? undefined,
        title: fallbackTitle,
      })

      let animeId = match.animeId
      let episodeNumber = match.episodeNumber
      let confidence = match.confidence
      let matchNeedsReview = match.needsReview
      let episodeId: string | null = null
      let importedFromBangumi = false

      if (animeId && episodeNumber != null) {
        const existing = await this.prisma.episode.findUnique({
          where: {
            animeId_number: { animeId, number: episodeNumber },
          },
          select: { id: true },
        })
        if (existing) {
          episodeId = existing.id
        } else {
          const ensured = await this.catalog.ensureEpisode(animeId, episodeNumber)
          episodeId = ensured.id
        }
      }

      // Manual magnets have no RSS pre-binding. Fall back to the same
      // structured parser, policy, and resolve/import path used by feeds.
      if (!episodeId) {
        const parsed = parseRelease(path.basename(video.name), fallbackTitle)
        const admission = parsed ? admitRelease(parsed) : null
        if (parsed && admission?.action === 'import') {
          try {
            const resolved = await matchReleaseWithFallback(
              parsed,
              (title, options) => this.catalog.resolveByTitle(title, options),
              {
                allowImport: true,
                year: parsed.year,
                season: parsed.season,
              },
            )
            if (resolved) {
              const ensured = await this.catalog.ensureEpisode(
                resolved.animeId,
                admission.episode,
              )
              animeId = resolved.animeId
              episodeNumber = admission.episode
              confidence = resolved.confidence
              matchNeedsReview = false
              episodeId = ensured.id
              importedFromBangumi = true
            }
          } catch (error) {
            this.logger.warn(
              `Bangumi auto-import failed for task ${task.id}: ${errorMessage(error)}`,
            )
          }
        }
      }

      if (animeId && episodeId && episodeNumber != null) {
        const auto =
          !matchNeedsReview &&
          confidence >= AUTO_MATCH_THRESHOLD &&
          (!task.needsReview || importedFromBangumi)
        await this.prisma.downloadTask.update({
          where: { id: task.id },
          data: {
            title: task.title.startsWith('Magnet ') ? video.name : task.title,
            animeId,
            episodeId,
            matchedEpisode: episodeNumber,
            matchConfidence: confidence,
            matchSource: 'HEURISTIC',
            needsReview: !auto,
            fileName: video.name,
            savePath: sourcePath,
            error: auto ? null : 'Match needs review before transcoding',
            ...(auto ? {} : { state: TaskState.NEEDS_REVIEW }),
          },
        })
        if (auto) {
          await this.startTranscode(task.id, episodeId, sourcePath)
        }
        return
      }

      await this.prisma.downloadTask.update({
        where: { id: task.id },
        data: {
          fileName: video.name,
          savePath: sourcePath,
          state: TaskState.NEEDS_REVIEW,
          needsReview: true,
          matchConfidence: match.confidence,
          matchSource: 'HEURISTIC',
          matchedEpisode: match.episodeNumber,
          error: match.animeId
            ? `Episode ${match.episodeNumber ?? '?'} is not in the catalog`
            : 'Could not match this release to an anime',
        },
      })
    } catch (error) {
      await this.failTask(task.id, errorMessage(error))
      throw error
    }
  }

  async processTranscode(
    taskId: string,
    episodeId: string,
    sourcePath: string,
  ): Promise<void> {
    const task = await this.prisma.downloadTask.findUnique({
      where: { id: taskId },
      select: { state: true, episodeId: true },
    })
    if (!task) return
    if (task.state !== TaskState.TRANSCODING && task.state !== TaskState.FAILED) {
      // A stale delivery must not run after a manual retry moved the task
      // back to QUEUED or after another attempt already published READY.
      return
    }
    if (task.episodeId && task.episodeId !== episodeId) {
      throw new Error(
        `Transcode task ${taskId} is bound to episode ${task.episodeId}, not ${episodeId}`,
      )
    }

    const updatableStates = { in: [TaskState.TRANSCODING, TaskState.FAILED] }
    try {
      await this.transcode.transcodeEpisode({ episodeId, sourcePath })
      await this.prisma.downloadTask.updateMany({
        where: { id: taskId, state: updatableStates },
        data: { state: TaskState.READY, progress: 100, error: null },
      })
    } catch (error) {
      await this.prisma.downloadTask.updateMany({
        where: { id: taskId, state: updatableStates },
        data: { state: TaskState.FAILED, error: errorMessage(error) },
      })
      throw error
    }
  }

  /**
   * Requeues tasks that were persisted as QUEUED but whose enqueue was lost
   * in a crash. Stable job ids make this safe to run on every worker start.
   */
  async reconcileQueuedTasks(): Promise<void> {
    // A crash after the atomic state claim leaves SCRAPING/DOWNLOADING or
    // TRANSCODING tasks with no live job. Reset stale rows before the queued
    // scan so they can be reclaimed. `updatedAt` polling during downloads
    // keeps live work fresh; the conditional update below loses safely if a
    // worker updates the row between the read and the reset.
    await this.resetStaleTasks(TaskState.SCRAPING, STALE_SCRAPING_MS)
    await this.resetStaleTasks(TaskState.DOWNLOADING, STALE_DOWNLOADING_MS)
    await this.resetStaleTasks(TaskState.TRANSCODING, STALE_TRANSCODING_MS)

    const tasks = await this.prisma.downloadTask.findMany({
      where: { state: TaskState.QUEUED },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: REQUEUE_LIMIT,
    })
    const results = await Promise.allSettled(
      tasks.map((task) => this.jobs.enqueueAcquire(task.id)),
    )
    const failed = results.filter((result) => result.status === 'rejected').length
    if (failed > 0) {
      this.logger.warn(`Could not requeue ${failed} of ${tasks.length} queued task(s)`)
    }
  }

  private async resetStaleTasks(state: TaskState, ageMs: number): Promise<void> {
    const cutoff = new Date(Date.now() - ageMs)
    const stale = await this.prisma.downloadTask.findMany({
      where: { state, updatedAt: { lt: cutoff } },
      select: { id: true },
      take: REQUEUE_LIMIT,
    })
    let reset = 0
    for (const task of stale) {
      const result = await this.prisma.downloadTask.updateMany({
        where: { id: task.id, state, updatedAt: { lt: cutoff } },
        data: {
          state: TaskState.QUEUED,
          progress: 0,
          error: `Recovered stale ${state.toLowerCase()} task`,
        },
      })
      reset += result.count
    }
    if (reset > 0) {
      this.logger.warn(`Recovered ${reset} stale ${state.toLowerCase()} task(s)`)
    }
  }

  async processRss(feedId?: string, limit?: number): Promise<RssSyncSummary> {
    try {
      return await this.rss.syncFeed(feedId, limit)
    } catch (error) {
      this.logger.error(`RSS sync failed: ${errorMessage(error)}`)
      throw error
    }
  }

  /**
   * Marks dead torrents even when no acquisition job is currently watching
   * them. The torrent is kept in qBittorrent so a manual retry can inspect or
   * resume it; only the task state is changed to STALLED/FAILED.
   */
  async reconcileDownloads(): Promise<void> {
    if (!this.qbittorrent.isEnabled()) return
    if (DOWNLOAD_STALL_MIN_PROGRESS <= 0) return
    const torrents = await this.qbittorrent.listTorrents()
    const cutoff = Math.floor((Date.now() - DOWNLOAD_NO_SEED_MS) / 1_000)
    let failed = 0

    for (const torrent of torrents) {
      if (torrent.state !== 'stalledDL') continue
      if (
        torrent.progress > 0 ||
        torrent.dlspeed > 0 ||
        torrent.num_seeds > 0 ||
        (torrent.num_complete ?? 0) > 0
      ) {
        continue
      }
      if (!torrent.added_on || torrent.added_on > cutoff) continue
      const taskId = taskIdFromTorrent(torrent)
      if (!taskId) continue
      if (
        await this.failStalledDownload(
          taskId,
          `No seeds after ${Math.round(DOWNLOAD_NO_SEED_MS / 60_000)} minutes (progress 0%)`,
        )
      ) {
        failed += 1
      }
    }

    if (failed > 0) {
      this.logger.warn(`Reconciled ${failed} stalled download(s)`)
    }
  }

  private async findExistingTorrent(
    taskId: string,
    knownHash: string | null,
  ): Promise<QbittorrentTorrent | null> {
    if (knownHash) {
      const matches = await this.qbittorrent.listTorrents({ hashes: [knownHash] })
      return (
        matches.find((item) => item.hash.toLowerCase() === knownHash.toLowerCase()) ?? null
      )
    }
    return selectTaskTorrent(await this.qbittorrent.listTorrents(), taskId)
  }

  private async waitForTorrent(
    taskId: string,
    knownHash: string | null,
  ): Promise<QbittorrentTorrent | null> {
    let startedAt = Date.now()
    let lastTick = startedAt
    let torrent: QbittorrentTorrent | null = null
    let observedTorrent = false
    let lastProgressAt = startedAt
    let lastProgress = 0

    while (Date.now() - startedAt < DOWNLOAD_MAX_MS) {
      if (knownHash) {
        const hash = knownHash
        const matches = await this.qbittorrent.listTorrents({ hashes: [hash] })
        torrent =
          matches.find((item) => item.hash.toLowerCase() === hash.toLowerCase()) ?? null
      } else {
        // Hashless RSS/HTTP tasks must only adopt a torrent tagged for this
        // task; picking the newest torrent can bind an unrelated download.
        torrent = selectTaskTorrent(await this.qbittorrent.listTorrents(), taskId)
      }

      const now = Date.now()
      if (torrent && !isTorrentComplete(torrent) && isTorrentStoppedState(torrent.state)) {
        // A manual pause must not consume the hard download deadline.
        startedAt += now - lastTick
      }
      lastTick = now

      if (torrent) {
        if (!observedTorrent) {
          observedTorrent = true
          lastProgress = torrent.progress
          lastProgressAt = Date.now()
        }
        if (!knownHash) {
          knownHash = torrent.hash
          await this.prisma.downloadTask.update({
            where: { id: taskId },
            data: { infohash: torrent.hash },
          })
        }
        const updated = await this.prisma.downloadTask.updateMany({
          where: {
            id: taskId,
            state: { in: [TaskState.SCRAPING, TaskState.DOWNLOADING] },
          },
          data: {
            state: TaskState.DOWNLOADING,
            progress: Math.max(0, Math.min(100, Math.round(torrent.progress * 100))),
            speedBps: BigInt(Math.max(0, Math.round(torrent.dlspeed))),
            etaSec: torrent.eta > 0 && torrent.eta < 86_400 ? torrent.eta : null,
          },
        })
        // A reconciler or a user may have failed/deleted this task while the
        // poll was in flight; stop instead of reviving a FAILED row.
        if (updated.count === 0) return null
        if (isTorrentComplete(torrent)) return torrent
        if (isTorrentInactive(torrent.state)) {
          // Queue, check, and paused time must not count toward the
          // no-progress window.
          lastProgressAt = Date.now()
        } else if (torrent.progress > lastProgress || torrent.dlspeed > 0) {
          lastProgress = torrent.progress
          lastProgressAt = Date.now()
        }
        const stallReason = downloadStallReason(torrent, Date.now() - lastProgressAt)
        if (stallReason) {
          await this.failStalledDownload(taskId, stallReason)
          return null
        }
      } else if (Date.now() - startedAt >= TORRENT_APPEAR_MS) {
        await this.failTask(
          taskId,
          taskTimeoutError('Torrent did not appear in qBittorrent'),
        )
        return null
      }

      await sleep(DOWNLOAD_POLL_MS)
    }

    throw new Error(
      taskTimeoutError(
        `Torrent download timed out after ${Math.round(DOWNLOAD_MAX_MS / 3_600_000)} hours`,
      ),
    )
  }

  private async failStalledDownload(
    taskId: string,
    message: string,
  ): Promise<boolean> {
    const updated = await this.prisma.downloadTask.updateMany({
      where: {
        id: taskId,
        state: { in: [TaskState.SCRAPING, TaskState.DOWNLOADING] },
      },
      data: { state: TaskState.FAILED, error: truncate(taskStalledError(message), 1_000) },
    })
    if (updated.count === 0) return false
    this.logger.warn(`Failing stalled task ${taskId}: ${message}`)
    // Keep the torrent in qBittorrent: the files may be partially downloaded,
    // and deleting them would risk losing progress or a hit-and-run.
    return true
  }

  private async startTranscode(
    taskId: string,
    episodeId: string,
    sourcePath: string,
  ): Promise<void> {
    const claimed = await this.prisma.downloadTask.updateMany({
      where: { id: taskId, state: { in: STARTABLE_TRANSCODE_STATES } },
      data: { state: TaskState.TRANSCODING, error: null },
    })
    if (claimed.count === 0) return

    try {
      await this.jobs.enqueueTranscode(taskId, episodeId, sourcePath)
    } catch (error) {
      await this.failTask(taskId, `Failed to enqueue transcode: ${errorMessage(error)}`)
      throw error
    }
  }

  private async failTask(taskId: string, message: string): Promise<void> {
    await this.prisma.downloadTask.update({
      where: { id: taskId },
      data: { state: TaskState.FAILED, error: truncate(message, 1_000) },
    })
  }
}
