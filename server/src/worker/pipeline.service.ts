import { stat } from 'node:fs/promises'
import path from 'node:path'
import { Injectable, Logger } from '@nestjs/common'
import { TaskState, type DownloadTask } from '@prisma/client'
import { QbSnapshotService } from '../acquisitions/qb-snapshot.service'
import {
  DuplicateTorrentError,
  QbittorrentService,
  isTorrentStoppedState,
  type QbittorrentFile,
  type QbittorrentTorrent,
} from '../acquisitions/qbittorrent.client'
import { duplicateBoundErrorMessage } from '../acquisitions/duplicate-torrent'
import { IdentifyService } from '../acquisitions/identify.service'
import { matchReleaseWithFallback } from '../acquisitions/release/match'
import { parseRelease } from '../acquisitions/release/parser'
import { admitRelease } from '../acquisitions/release/policy'
import {
  animeSeason,
  episodeRangeReviewReason,
  resolveEpisodeNumber,
} from '../acquisitions/release/episode'
import { RssService, type RssSyncSummary } from '../acquisitions/rss.service'
import { CatalogImportService } from '../catalog/catalog-import.service'
import { env } from '../common/env'
import { taskStalledError, taskTimeoutError } from '../common/task-errors'
import { JobsService } from '../jobs/jobs.service'
import { TranscodeService } from '../media/transcode.service'
import { PrismaService } from '../prisma/prisma.service'
import { selectTaskTorrent, taskTorrentTag } from './torrent-match'

const VIDEO_EXTENSION = /\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts)$/i
const DOWNLOAD_MAX_MS = env.DOWNLOAD_MAX_MS
const DOWNLOAD_NO_SEED_MS = env.DOWNLOAD_NO_SEED_MS
const DOWNLOAD_STALL_MS = env.DOWNLOAD_STALL_MS
const DOWNLOAD_STALL_MIN_PROGRESS = env.DOWNLOAD_STALL_MIN_PROGRESS
const TORRENT_APPEAR_MS = 5 * 60_000
const TORRENT_REGISTRATION_ATTEMPTS = 10
const TORRENT_REGISTRATION_DELAY_MS = 500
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
  return ['uploading', 'pausedUP', 'stoppedUP', 'queuedUP', 'stalledUP', 'forcedUP'].includes(
    torrent.state,
  )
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
  return isTorrentStoppedState(state) || (state !== undefined && WAITING_TORRENT_STATES.has(state))
}

interface DownloadStallStats {
  progress: number
  dlspeed: number
  num_seeds: number
  num_complete?: number
  state?: string
}

interface DownloadMonitorState {
  startedAt: number
  lastProgressAt: number
  lastProgress: number
  lastScanAt: number
  torrentSeen: boolean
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

  const progressPercent = Math.max(0, Math.min(100, Math.floor(stats.progress * 100)))
  // Once a release has downloaded a meaningful part, leave it alone: failing
  // it risks losing progress and causing a hit-and-run. Slow is not dead.
  if (progressPercent >= minProgress) return null

  if (stats.num_seeds === 0 && (stats.num_complete ?? 0) === 0 && noProgressMs >= noSeedMs) {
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
      .filter(
        (file) =>
          VIDEO_EXTENSION.test(file.name) && !/(?:^|\/)(?:sample|trailer)\b/i.test(file.name),
      )
      .filter((file) => file.progress >= 0.999)
      .sort((left, right) => right.size - left.size)[0] ?? null
  )
}

function torrentFileDiagnostics(files: QbittorrentFile[]): string {
  const limit = 20
  return JSON.stringify({
    totalFiles: files.length,
    truncated: files.length > limit,
    files: files.slice(0, limit).map((file) => ({
      name: path.basename(file.name).slice(0, 160),
      size: file.size,
      progress: file.progress,
      priority: file.priority,
    })),
  })
}

function truncate(value: string, max = 1_000): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

function errorMessage(error: unknown): string {
  return truncate(error instanceof Error ? error.message : String(error))
}

@Injectable()
export class PipelineService {
  private readonly logger = new Logger(PipelineService.name)
  private readonly monitorStates = new Map<string, DownloadMonitorState>()
  private monitorRunning = false

  constructor(
    private readonly prisma: PrismaService,
    private readonly qbittorrent: QbittorrentService,
    private readonly qbSnapshot: QbSnapshotService,
    private readonly identify: IdentifyService,
    private readonly catalog: CatalogImportService,
    private readonly transcode: TranscodeService,
    private readonly rss: RssService,
    private readonly jobs: JobsService,
  ) {}

  async processAcquire(taskId: string): Promise<void> {
    const task = await this.prisma.downloadTask.findUnique({ where: { id: taskId } })
    if (!task || BLOCKED_ACQUIRE_STATES.has(task.state)) return
    if (await this.jobs.isTaskCancelled(task.id)) return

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
      let infohash = task.infohash?.toLowerCase() ?? null
      const existingBeforePrepare = await this.findExistingTorrent(task.id, task.infohash)

      if (!existingBeforePrepare) {
        const prepared = await this.qbittorrent.prepareTorrentSource(source)
        if (prepared.kind === 'file' && prepared.infohashError) {
          this.logger.warn(
            `Could not compute infohash for task ${task.id}; falling back to qBittorrent tag lookup: ${prepared.infohashError}`,
          )
        }

        const computedInfohash = prepared.infohash?.toLowerCase() ?? null
        if (infohash && computedInfohash && infohash !== computedInfohash) {
          const message = `Torrent source infohash changed from ${infohash} to ${computedInfohash}`
          this.logger.warn(`Failing task ${task.id}: ${message}`)
          await this.failTask(task.id, message)
          return
        }

        if (computedInfohash) {
          const duplicate = await this.prisma.downloadTask.findUnique({
            where: { infohash: computedInfohash },
          })
          if (duplicate && duplicate.id !== task.id) {
            await this.resolveDuplicateAcquire(task, duplicate, computedInfohash)
            return
          }

          if (infohash !== computedInfohash) {
            try {
              await this.prisma.downloadTask.update({
                where: { id: task.id },
                data: { infohash: computedInfohash },
              })
            } catch (error) {
              if (!isUniqueConstraintError(error)) throw error
              const raced = await this.prisma.downloadTask.findUnique({
                where: { infohash: computedInfohash },
              })
              if (raced && raced.id !== task.id) {
                await this.resolveDuplicateAcquire(task, raced, computedInfohash)
                return
              }
              throw error
            }
            infohash = computedInfohash
          }
        }

        // A retry/reconciliation may run after the torrent was already added.
        // qBittorrent rejects a duplicate add with 409 Conflict, so look it up
        // first and treat a duplicate rejection as success only when the
        // torrent is now present or identifiable by the computed infohash.
        const existing = await this.findExistingTorrent(task.id, infohash)
        if (!existing) {
          try {
            await this.qbittorrent.addPreparedTorrent(
              prepared,
              undefined,
              undefined,
              taskTorrentTag(task.id),
            )
          } catch (error) {
            if (error instanceof DuplicateTorrentError && error.infohash) {
              const afterAdd = await this.findExistingTorrent(task.id, error.infohash.toLowerCase())
              if (!afterAdd) throw error
            } else {
              const afterAdd = await this.findExistingTorrent(task.id, infohash)
              if (!afterAdd) throw error
            }
          }
        }
      }

      if (await this.jobs.isTaskCancelled(task.id)) {
        const owned = await this.findExistingTorrent(task.id, infohash)
        if (owned) await this.qbittorrent.deleteTorrent(owned.hash, false)
        return
      }

      // The add phase only registers the torrent and returns. The monitor
      // loop owns progress, completion, stalls, and transcode hand-off.
      const torrent = await this.waitForTorrentRegistration(task.id, infohash)
      if (torrent) await this.markTorrentDownloading(task.id, torrent)
    } catch (error) {
      await this.failTask(task.id, errorMessage(error))
      throw error
    }
  }

  private async resolveDuplicateAcquire(
    task: DownloadTask,
    existing: DownloadTask,
    infohash: string,
  ): Promise<void> {
    const bindingConflict = Boolean(
      (existing.animeId && task.animeId && existing.animeId !== task.animeId) ||
      (existing.episodeId && task.episodeId && existing.episodeId !== task.episodeId),
    )
    if (bindingConflict) {
      const message = duplicateBoundErrorMessage(existing.id, existing.title)
      this.logger.warn(
        `Duplicate torrent ${infohash} for task ${task.id} conflicts with existing binding on task ${existing.id} (state=${existing.state})`,
      )
      await this.discardDuplicateTask(task, 'NEEDS_REVIEW', message)
      return
    }

    if (existing.state === TaskState.FAILED || existing.state === TaskState.QUEUED) {
      if (task.animeId && task.episodeId && (!existing.animeId || !existing.episodeId)) {
        await this.prisma.downloadTask.update({
          where: { id: existing.id },
          data: {
            animeId: existing.animeId ?? task.animeId,
            episodeId: existing.episodeId ?? task.episodeId,
            matchedEpisode: task.matchedEpisode,
            matchConfidence: 1,
            matchSource: 'RSS_BOUND',
            needsReview: false,
            error: null,
          },
        })
      }
      try {
        await this.jobs.clearTaskCancellation(existing.id)
        await this.jobs.enqueueAcquire(existing.id)
      } catch (error) {
        this.logger.warn(
          `Could not requeue existing task ${existing.id} while deduplicating task ${task.id}: ${errorMessage(error)}`,
        )
      }
    }

    const message = `Duplicate of existing download task ${existing.id} (${truncate(existing.title, 160)})`
    this.logger.log(
      `Duplicate torrent ${infohash}: discarding task ${task.id} in favor of existing task ${existing.id} (state=${existing.state})`,
    )
    await this.discardDuplicateTask(task, 'IGNORED', message)
  }

  private async discardDuplicateTask(
    task: DownloadTask,
    rssState: 'IGNORED' | 'NEEDS_REVIEW',
    message: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.rssItem.updateMany({
        where: { taskId: task.id },
        data: { state: rssState, taskId: null, error: truncate(message, 500) },
      })
      await tx.downloadTask.delete({ where: { id: task.id } })
    })
    await this.jobs.cancelTask(task.id)
  }

  /**
   * Scans every task in SCRAPING/DOWNLOADING and lets qBittorrent own the
   * actual download concurrency. This replaces the old long-lived
   * processAcquire wait loop, so a slow torrent cannot occupy an acquisition
   * worker slot.
   */
  async monitorDownloads(): Promise<void> {
    if (this.monitorRunning) return
    this.monitorRunning = true
    try {
      const tasks = await this.prisma.downloadTask.findMany({
        where: { state: { in: [TaskState.SCRAPING, TaskState.DOWNLOADING] } },
        orderBy: { createdAt: 'asc' },
        take: 200,
      })
      const now = Date.now()
      if (tasks.length === 0) {
        this.monitorStates.clear()
        return
      }
      if (!this.qbittorrent.isEnabled()) return

      const snapshot = await this.qbSnapshot.getSnapshot({ force: true })
      if (snapshot.stale) {
        this.logger.warn(
          `Download monitor skipped: qBittorrent snapshot unavailable (${snapshot.error ?? 'unknown error'})`,
        )
        return
      }
      const torrents = snapshot.torrents
      const cancelled = await this.jobs.getCancelledTaskIds(tasks.map((task) => task.id))

      const seen = new Set<string>()
      for (const task of tasks) {
        seen.add(task.id)
        if (cancelled.has(task.id)) {
          this.monitorStates.delete(task.id)
          continue
        }
        try {
          await this.monitorTask(task, torrents, now)
        } catch (error) {
          this.logger.warn(`Download monitor failed for task ${task.id}: ${errorMessage(error)}`)
        }
      }
      for (const taskId of this.monitorStates.keys()) {
        if (!seen.has(taskId)) this.monitorStates.delete(taskId)
      }
    } finally {
      this.monitorRunning = false
    }
  }

  private async monitorTask(
    task: DownloadTask,
    torrents: QbittorrentTorrent[],
    now: number,
  ): Promise<void> {
    let state = this.monitorStates.get(task.id)
    if (!state) {
      state = {
        startedAt: now,
        lastProgressAt: now,
        lastProgress: task.progress / 100,
        lastScanAt: now,
        torrentSeen: false,
      }
      this.monitorStates.set(task.id, state)
    }

    const infohash = task.infohash?.toLowerCase()
    const torrent =
      (infohash ? torrents.find((item) => item.hash.toLowerCase() === infohash) : undefined) ??
      selectTaskTorrent(torrents, task.id)
    if (!torrent) {
      if (now - state.startedAt >= TORRENT_APPEAR_MS) {
        await this.failTask(task.id, taskTimeoutError('Torrent did not appear in qBittorrent'))
        this.monitorStates.delete(task.id)
      }
      return
    }

    if (!state.torrentSeen) {
      // A late registration (or a worker restart) must not inherit the stall
      // clock from before the torrent was observable.
      state.torrentSeen = true
      state.lastProgress = torrent.progress
      state.lastProgressAt = now
    }

    const updated = await this.prisma.downloadTask.updateMany({
      where: {
        id: task.id,
        state: { in: [TaskState.SCRAPING, TaskState.DOWNLOADING] },
      },
      data: {
        state: TaskState.DOWNLOADING,
        infohash: torrent.hash,
        progress: Math.max(0, Math.min(100, Math.round(torrent.progress * 100))),
        speedBps: BigInt(Math.max(0, Math.round(torrent.dlspeed))),
        etaSec: torrent.eta > 0 && torrent.eta < 86_400 ? torrent.eta : null,
      },
    })
    if (updated.count === 0) {
      this.monitorStates.delete(task.id)
      return
    }

    const paused = !isTorrentComplete(torrent) && isTorrentStoppedState(torrent.state)
    if (paused) {
      // A manual pause must not consume the hard deadline or stall window.
      state.startedAt += now - state.lastScanAt
      state.lastProgressAt = now
    }
    state.lastScanAt = now

    if (isTorrentComplete(torrent)) {
      try {
        await this.finalizeDownload(task.id, torrent)
      } finally {
        this.monitorStates.delete(task.id)
      }
      return
    }

    if (isTorrentInactive(torrent.state)) {
      state.lastProgressAt = now
    } else if (torrent.progress > state.lastProgress || torrent.dlspeed > 0) {
      state.lastProgress = torrent.progress
      state.lastProgressAt = now
    }

    const stallReason = downloadStallReason(torrent, now - state.lastProgressAt)
    if (stallReason) {
      await this.failStalledDownload(task.id, stallReason)
      this.monitorStates.delete(task.id)
      return
    }

    if (!paused && now - state.startedAt >= DOWNLOAD_MAX_MS) {
      await this.failTask(
        task.id,
        taskTimeoutError(
          `Torrent download timed out after ${Math.round(DOWNLOAD_MAX_MS / 3_600_000)} hours`,
        ),
      )
      this.monitorStates.delete(task.id)
    }
  }

  private async waitForTorrentRegistration(
    taskId: string,
    knownHash: string | null,
  ): Promise<QbittorrentTorrent | null> {
    for (let attempt = 0; attempt < TORRENT_REGISTRATION_ATTEMPTS; attempt += 1) {
      const torrent = await this.findExistingTorrent(taskId, knownHash)
      if (torrent) return torrent
      if (attempt + 1 < TORRENT_REGISTRATION_ATTEMPTS) {
        await sleep(TORRENT_REGISTRATION_DELAY_MS)
      }
    }
    return null
  }

  private async markTorrentDownloading(taskId: string, torrent: QbittorrentTorrent): Promise<void> {
    await this.prisma.downloadTask.updateMany({
      where: {
        id: taskId,
        state: { in: [TaskState.SCRAPING, TaskState.DOWNLOADING] },
      },
      data: {
        state: TaskState.DOWNLOADING,
        infohash: torrent.hash,
        progress: Math.max(0, Math.min(100, Math.round(torrent.progress * 100))),
        speedBps: BigInt(Math.max(0, Math.round(torrent.dlspeed))),
        etaSec: torrent.eta > 0 && torrent.eta < 86_400 ? torrent.eta : null,
      },
    })
  }

  private async finalizeDownload(taskId: string, torrent: QbittorrentTorrent): Promise<void> {
    const task = await this.prisma.downloadTask.findUnique({ where: { id: taskId } })
    if (!task) return
    if (await this.jobs.isTaskCancelled(taskId)) return
    if (task.state !== TaskState.DOWNLOADING && task.state !== TaskState.SCRAPING) {
      return
    }

    try {
      this.logger.log(
        `Finalizing download task ${task.id} from qB torrent ${torrent.hash}: state=${torrent.state} progress=${torrent.progress} size=${torrent.size} downloaded=${torrent.downloaded}`,
      )
      const files = await this.qbittorrent.getFiles(torrent.hash)
      const video = chooseVideoFile(files)
      if (!video) {
        this.logger.warn(
          `Download finalize could not select a complete video file for task ${task.id} (hash=${torrent.hash}, state=${torrent.state}, progress=${torrent.progress}): ${torrentFileDiagnostics(files)}`,
        )
        await this.failTask(task.id, 'Download finished but no video file was found')
        return
      }
      this.logger.log(
        `Download finalize selected video for task ${task.id}: file=${JSON.stringify(path.basename(video.name))} size=${video.size} progress=${video.progress}`,
      )

      const sourcePath = path.resolve(torrent.save_path, video.name)
      const downloadRoot = path.resolve(process.env.DOWNLOAD_ROOT ?? '/downloads')
      const relativeSource = path.relative(downloadRoot, sourcePath)
      if (
        relativeSource.length === 0 ||
        relativeSource.startsWith('..') ||
        path.isAbsolute(relativeSource)
      ) {
        this.logger.warn(
          `Download finalize rejected task ${task.id}: file is outside the download root (file=${JSON.stringify(path.basename(video.name))})`,
        )
        await this.failTask(task.id, 'Downloaded file is outside the download root')
        return
      }
      const fileStat = await stat(sourcePath).catch(() => null)
      if (!fileStat?.isFile()) {
        this.logger.warn(
          `Download finalize failed for task ${task.id}: selected file is missing on disk (file=${JSON.stringify(path.basename(video.name))}, savePath=${JSON.stringify(truncate(torrent.save_path ?? '', 200))})`,
        )
        await this.failTask(task.id, 'Downloaded video file is missing on disk')
        return
      }

      // RSS-acquired tasks are already bound to an anime and episode. Trust
      // that binding instead of re-running heuristic identification, which
      // could silently move the download to a different title.
      if (
        (task.matchSource === 'RSS_BOUND' || task.matchSource === 'MANUAL') &&
        task.animeId &&
        task.episodeId
      ) {
        const episode = await this.prisma.episode.findUnique({
          where: { id: task.episodeId },
          select: { id: true, animeId: true, number: true },
        })
        if (!episode || episode.animeId !== task.animeId) {
          await this.failTask(task.id, 'The task binding points to a missing episode')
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
      const parsedFileName = parseRelease(path.basename(video.name), fallbackTitle)
      const match = await this.identify.identify(video.name, {
        // A review retry must re-identify without biasing the search toward
        // the tentative match that a human has not confirmed yet.
        animeId: task.needsReview ? undefined : (task.animeId ?? undefined),
        title: fallbackTitle,
      })

      let animeId = match.animeId
      let episodeNumber = match.episodeNumber
      let confidence = match.confidence
      let matchNeedsReview = match.needsReview
      let importedFromBangumi = false
      let matchMismatch = false

      // Manual magnets have no RSS pre-binding. Fall back to the same
      // structured parser, policy, and resolve/import path used by feeds.
      if (animeId == null || episodeNumber == null) {
        const parsed = parsedFileName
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
                episode: admission.episode,
              },
            )
            if (resolved) {
              animeId = resolved.animeId
              episodeNumber = admission.episode
              confidence = resolved.confidence
              matchNeedsReview = false
              importedFromBangumi = true
              matchMismatch = Boolean(resolved.episodeMismatch)
            }
          } catch (error) {
            this.logger.warn(
              `Bangumi auto-import failed for task ${task.id}: ${errorMessage(error)}`,
            )
          }
        }
      }

      if (animeId && episodeNumber != null) {
        const anime = await this.prisma.anime.findUnique({
          where: { id: animeId },
          select: {
            titleCn: true,
            titleJa: true,
            titleRomaji: true,
            episodeOffset: true,
            totalEpisodes: true,
          },
        })
        if (anime) {
          episodeNumber = resolveEpisodeNumber(
            episodeNumber,
            parsedFileName?.season ?? null,
            animeSeason([anime.titleCn, anime.titleJa, anime.titleRomaji]),
            anime.totalEpisodes,
            0,
            anime.episodeOffset,
          )
          const rangeReason = episodeRangeReviewReason(
            anime.titleCn,
            episodeNumber,
            anime.totalEpisodes,
          )
          if (rangeReason || matchMismatch) {
            await this.prisma.downloadTask.update({
              where: { id: task.id },
              data: {
                fileName: video.name,
                savePath: sourcePath,
                animeId,
                matchedEpisode: episodeNumber,
                matchConfidence: confidence,
                matchSource: 'HEURISTIC',
                needsReview: true,
                state: TaskState.NEEDS_REVIEW,
                error: matchMismatch
                  ? `Could not choose a local season for episode ${episodeNumber}; bind it manually or set an episode offset`
                  : rangeReason,
              },
            })
            return
          }
        }

        const existing = await this.prisma.episode.findUnique({
          where: {
            animeId_number: { animeId, number: episodeNumber },
          },
          select: { id: true },
        })
        const episodeId =
          existing?.id ?? (await this.catalog.ensureEpisode(animeId, episodeNumber)).id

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
      const message = errorMessage(error)
      this.logger.warn(`Download finalize failed for task ${task.id}: ${message}`)
      await this.failTask(task.id, message)
      throw error
    }
  }

  async processTranscode(taskId: string, episodeId: string, sourcePath: string): Promise<void> {
    const task = await this.prisma.downloadTask.findUnique({
      where: { id: taskId },
      select: { state: true, episodeId: true },
    })
    if (!task) return
    if (await this.jobs.isTaskCancelled(taskId)) return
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
    const results = await Promise.allSettled(tasks.map((task) => this.jobs.enqueueAcquire(task.id)))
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

  private async findExistingTorrent(
    taskId: string,
    knownHash: string | null,
  ): Promise<QbittorrentTorrent | null> {
    const snapshot = await this.qbSnapshot.getSnapshot({ force: true })
    if (snapshot.stale) return null
    if (knownHash) {
      const exact =
        snapshot.torrents.find((item) => item.hash.toLowerCase() === knownHash.toLowerCase()) ??
        null
      if (exact) return exact
    }
    // A retry may have re-added a torrent whose hash differs from the stored
    // one. The task tag is the durable identity, so prefer it over adding a
    // duplicate or waiting forever for the stale hash.
    return selectTaskTorrent(snapshot.torrents, taskId)
  }

  private async failStalledDownload(taskId: string, message: string): Promise<boolean> {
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
    if (await this.jobs.isTaskCancelled(taskId)) return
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
    await this.prisma.downloadTask.updateMany({
      where: { id: taskId },
      data: { state: TaskState.FAILED, error: truncate(message, 1_000) },
    })
  }
}
