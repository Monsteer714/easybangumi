import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { Queue } from 'bullmq'
import IORedis from 'ioredis'
import { env } from '../common/env'
import {
  JOB_NAMES,
  QUEUE_NAMES,
  type AcquireJobData,
  type JobsPort,
  type RssSyncJobData,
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

interface StableJob {
  getState(): Promise<string>
  remove(): Promise<void>
}

@Injectable()
export class JobsService implements JobsPort, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name)
  private readonly connection: IORedis
  private readonly acquisition: Queue<AcquireJobData, void, 'acquire'>
  private readonly transcode: Queue<TranscodeJobData, void, 'transcode'>
  private readonly maintenance: Queue<RssSyncJobData, void, 'rss-sync'>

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
    this.maintenance = new Queue<RssSyncJobData, void, 'rss-sync'>(QUEUE_NAMES.maintenance, {
      connection: this.connection,
    })
  }

  get redis(): IORedis {
    return this.connection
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

  async enqueueRssSync(feedId?: string): Promise<void> {
    try {
      await this.maintenance.add(JOB_NAMES.rssSync, feedId ? { feedId } : {}, JOB_OPTIONS)
    } catch (error) {
      this.queueError('maintenance', error)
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
  ): Promise<void> {
    const existing = await findExisting(jobId)
    if (existing) {
      const state = await existing.getState()
      if (state !== 'completed' && state !== 'failed') return
      await existing.remove()
    }
    await add(jobId)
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
