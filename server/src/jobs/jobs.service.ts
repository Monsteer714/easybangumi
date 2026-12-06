import {
  BadRequestException,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common'
import { Queue } from 'bullmq'
import IORedis from 'ioredis'
import type { RssSyncSummary } from '../acquisitions/rss.service'
import { env } from '../common/env'
import {
  JOB_NAMES,
  QUEUE_NAMES,
  RSS_SYNC_JOB_ID_PATTERN,
  rssSyncJobId,
  type AcquireJobData,
  type JobsPort,
  type RssSyncJobData,
  type RssSyncJobInfo,
  type TranscodeJobData,
} from './contracts'

const JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: 200,
  removeOnFail: 500,
}

function acquireJobId(taskId: string): string {
  return `acquire-${taskId}`
}

function transcodeJobId(taskId: string): string {
  return `transcode-${taskId}`
}

export interface StableJob {
  getState(): Promise<string>
  remove(): Promise<void>
}

export interface QueueCounts {
  wait: number
  active: number
  completed: number
  failed: number
  delayed: number
  paused: number
}

export type QueueSnapshot = Record<'acquisition' | 'transcode' | 'maintenance', QueueCounts>

function normalizeQueueCounts(raw: Record<string, number>): QueueCounts {
  return {
    wait: raw.wait ?? 0,
    active: raw.active ?? 0,
    completed: raw.completed ?? 0,
    failed: raw.failed ?? 0,
    delayed: raw.delayed ?? 0,
    paused: raw.paused ?? 0,
  }
}

@Injectable()
export class JobsService implements JobsPort, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name)
  private readonly connection: IORedis
  private readonly acquisition: Queue<AcquireJobData, void, 'acquire'>
  private readonly transcode: Queue<TranscodeJobData, void, 'transcode'>
  private readonly maintenance: Queue<RssSyncJobData, RssSyncSummary, 'rss-sync'>

  constructor() {
    this.connection = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
    })
    this.connection.on('error', (error) => {
      this.logger.warn(`Redis connection error: ${error.message}`)
    })
    this.acquisition = new Queue<AcquireJobData, void, 'acquire'>(QUEUE_NAMES.acquisition, {
      connection: this.connection,
    })
    this.transcode = new Queue<TranscodeJobData, void, 'transcode'>(QUEUE_NAMES.transcode, {
      connection: this.connection,
    })
    this.maintenance = new Queue<RssSyncJobData, RssSyncSummary, 'rss-sync'>(
      QUEUE_NAMES.maintenance,
      {
        connection: this.connection,
      },
    )
  }

  get redis(): IORedis {
    return this.connection
  }

  async getQueueCounts(): Promise<QueueSnapshot> {
    const [acquisition, transcode, maintenance] = await Promise.all([
      this.acquisition.getJobCounts('wait', 'active', 'completed', 'failed', 'delayed', 'paused'),
      this.transcode.getJobCounts('wait', 'active', 'completed', 'failed', 'delayed', 'paused'),
      this.maintenance.getJobCounts(
        'wait',
        'active',
        'completed',
        'failed',
        'delayed',
        'paused',
      ),
    ])
    return {
      acquisition: normalizeQueueCounts(acquisition),
      transcode: normalizeQueueCounts(transcode),
      maintenance: normalizeQueueCounts(maintenance),
    }
  }

  async enqueueAcquire(taskId: string): Promise<void> {
    const jobId = acquireJobId(taskId)
    try {
      await this.addStableJob(
        (id) => this.acquisition.getJob(id),
        (id) => this.acquisition.add(JOB_NAMES.acquire, { taskId }, { ...JOB_OPTIONS, jobId: id }),
        jobId,
      )
    } catch (error) {
      this.queueError('acquisition', error)
    }
  }

  async enqueueTranscode(
    taskId: string,
    episodeId: string,
    sourcePath: string,
  ): Promise<void> {
    const jobId = transcodeJobId(taskId)
    try {
      await this.addStableJob(
        (id) => this.transcode.getJob(id),
        (id) =>
          this.transcode.add(
            JOB_NAMES.transcode,
            { taskId, episodeId, sourcePath },
            { ...JOB_OPTIONS, jobId: id },
          ),
        jobId,
      )
    } catch (error) {
      this.queueError('transcode', error)
    }
  }

  async enqueueRssSync(feedId?: string, limit?: number): Promise<string> {
    const jobId = rssSyncJobId(feedId, limit)
    const data: RssSyncJobData = {}
    if (feedId !== undefined) data.feedId = feedId
    if (limit !== undefined) data.limit = limit

    try {
      return await this.addStableJob(
        (id) => this.maintenance.getJob(id),
        (id) =>
          this.maintenance.add(JOB_NAMES.rssSync, data, { ...JOB_OPTIONS, jobId: id }),
        jobId,
      )
    } catch (error) {
      this.queueError('maintenance', error)
    }
  }

  async getRssSyncJob(jobId: string): Promise<RssSyncJobInfo | null> {
    if (!RSS_SYNC_JOB_ID_PATTERN.test(jobId)) {
      throw new BadRequestException('Invalid RSS sync job id')
    }

    const job = await this.maintenance.getJob(jobId)
    if (!job) return null

    const state = await job.getState()
    return {
      id: job.id ?? jobId,
      state,
      ...(state === 'completed' ? { result: job.returnvalue } : {}),
      ...(state === 'failed' ? { error: job.failedReason } : {}),
    }
  }

  /**
   * Adds a job with a deterministic id. BullMQ already de-duplicates queued
   * jobs by id, but finished jobs are retained for inspection, so they must be
   * removed before a retry can create fresh work under the same id.
   */
  private async addStableJob(
    findExisting: (jobId: string) => Promise<StableJob | null | undefined>,
    add: (jobId: string) => Promise<unknown>,
    jobId: string,
  ): Promise<string> {
    const existing = await findExisting(jobId)
    if (existing) {
      const state = await existing.getState()
      if (state !== 'completed' && state !== 'failed') return jobId
      await existing.remove()
    }
    await add(jobId)
    return jobId
  }

  private queueError(queue: string, error: unknown): never {
    const message = error instanceof Error ? error.message : String(error)
    this.logger.error(`Queue ${queue} unavailable: ${message}`)
    throw new Error('Job queue unavailable. Check Redis and try again.')
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([
      this.acquisition.close(),
      this.transcode.close(),
      this.maintenance.close(),
    ])
    await this.connection.quit().catch(() => undefined)
  }
}
