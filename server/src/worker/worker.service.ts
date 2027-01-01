import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common'
import { Worker } from 'bullmq'
import { BangumiSyncService } from '../bangumi/bangumi-sync.service'
import { env } from '../common/env'
import { JOB_NAMES, QUEUE_NAMES } from '../jobs/contracts'
import { JobsService } from '../jobs/jobs.service'
import { PipelineService } from './pipeline.service'

const BANGUMI_SWEEP_INTERVAL_MS = 60_000

@Injectable()
export class WorkerService implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkerService.name)
  private readonly workers: Worker[] = []
  private reconcileTimer: ReturnType<typeof setInterval> | null = null
  private downloadTimer: ReturnType<typeof setInterval> | null = null
  private bangumiSweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly jobs: JobsService,
    private readonly pipeline: PipelineService,
    private readonly bangumiSync: BangumiSyncService,
  ) {}

  async start(): Promise<void> {
    const connection = this.jobs.redis
    const acquisition = new Worker(
      QUEUE_NAMES.acquisition,
      async (job) => {
        if (job.name !== JOB_NAMES.acquire) return
        await this.pipeline.processAcquire(job.data.taskId)
      },
      { connection, concurrency: env.ACQUISITION_CONCURRENCY },
    )

    const transcode = new Worker(
      QUEUE_NAMES.transcode,
      async (job) => {
        if (job.name !== JOB_NAMES.transcode) return
        await this.pipeline.processTranscode(
          job.data.taskId,
          job.data.episodeId,
          job.data.sourcePath,
        )
      },
      { connection, concurrency: env.TRANSCODE_CONCURRENCY },
    )

    const maintenance = new Worker(
      QUEUE_NAMES.maintenance,
      async (job) => {
        if (job.name !== JOB_NAMES.rssSync) return
        return this.pipeline.processRss(job.data.feedId, job.data.limit)
      },
      { connection, concurrency: 1 },
    )

    const bangumi = new Worker(
      QUEUE_NAMES.bangumi,
      async (job) => {
        if (job.name !== JOB_NAMES.bangumiSync) return
        await this.bangumiSync.processOutbox(job.data.outboxId)
      },
      { connection, concurrency: 1 },
    )

    this.workers.push(acquisition, transcode, maintenance, bangumi)
    for (const worker of this.workers) {
      worker.on('completed', (job) => {
        this.logger.log(`${worker.name} job ${job.id} (${job.name}) completed`)
      })
      worker.on('failed', (job, error) => {
        this.logger.error(
          `${worker.name} job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed: ${error.message}`,
        )
      })
    }

    this.logger.log('Worker started for acquisition, transcode, maintenance, and bangumi queues')

    try {
      await this.pipeline.reconcileQueuedTasks()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`Task reconciliation failed: ${message}`)
    }

    this.reconcileTimer = setInterval(() => {
      void this.pipeline.reconcileQueuedTasks().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        this.logger.warn(`Periodic task reconciliation failed: ${message}`)
      })
    }, 5 * 60_000)
    this.reconcileTimer.unref?.()

    const runBangumiSweep = (): void => {
      void this.bangumiSync.sweep().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        this.logger.warn(`Bangumi outbox sweep failed: ${message}`)
      })
    }
    runBangumiSweep()
    this.bangumiSweepTimer = setInterval(runBangumiSweep, BANGUMI_SWEEP_INTERVAL_MS)
    this.bangumiSweepTimer.unref?.()

    void this.pipeline.monitorDownloads().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`Download monitor failed: ${message}`)
    })
    this.downloadTimer = setInterval(() => {
      void this.pipeline.monitorDownloads().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        this.logger.warn(`Download monitor failed: ${message}`)
      })
    }, 5_000)
    this.downloadTimer.unref?.()
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer)
    if (this.downloadTimer) clearInterval(this.downloadTimer)
    if (this.bangumiSweepTimer) clearInterval(this.bangumiSweepTimer)
    this.reconcileTimer = null
    this.downloadTimer = null
    this.bangumiSweepTimer = null
    await Promise.allSettled(this.workers.map((worker) => worker.close()))
  }
}
