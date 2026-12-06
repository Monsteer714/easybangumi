import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common'
import { QueueEvents } from 'bullmq'
import {
  WORKER_HEARTBEAT_KEY,
  WORKER_HEARTBEAT_TTL_MS,
  type WorkerHeartbeat,
} from '../common/worker-heartbeat'
import { QUEUE_NAMES } from '../jobs/contracts'
import { JobsService } from '../jobs/jobs.service'

/**
 * Publishes a short-lived heartbeat for the admin status endpoint. Queue event
 * listeners also keep lightweight completed/failed counters for this process.
 */
@Injectable()
export class WorkerHeartbeatService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WorkerHeartbeatService.name)
  private readonly startedAt = new Date().toISOString()
  private readonly events: QueueEvents[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private jobsCompleted = 0
  private jobsFailed = 0

  constructor(private readonly jobs: JobsService) {}

  onApplicationBootstrap(): void {
    for (const queue of Object.values(QUEUE_NAMES)) {
      const events = new QueueEvents(queue, { connection: this.jobs.redis })
      events.on('completed', () => {
        this.jobsCompleted += 1
      })
      events.on('failed', () => {
        this.jobsFailed += 1
      })
      events.on('error', (error) => {
        this.logger.warn(`Queue events for ${queue} failed: ${error.message}`)
      })
      this.events.push(events)
    }

    void this.publish()
    this.timer = setInterval(() => void this.publish(), 10_000)
    this.timer.unref?.()
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await Promise.allSettled(this.events.map((events) => events.close()))
    await this.jobs.redis.del(WORKER_HEARTBEAT_KEY).catch(() => undefined)
  }

  private async publish(): Promise<void> {
    const heartbeat: WorkerHeartbeat = {
      pid: process.pid,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
      queues: Object.values(QUEUE_NAMES),
      jobsCompleted: this.jobsCompleted,
      jobsFailed: this.jobsFailed,
    }
    try {
      await this.jobs.redis.set(
        WORKER_HEARTBEAT_KEY,
        JSON.stringify(heartbeat),
        'PX',
        WORKER_HEARTBEAT_TTL_MS,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`Could not publish worker heartbeat: ${message}`)
    }
  }
}
