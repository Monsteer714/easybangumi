import { Injectable } from '@nestjs/common'
import { TaskState } from '@prisma/client'
import { TASK_TIMEOUT_PREFIX } from '../common/task-errors'
import {
  WORKER_HEARTBEAT_KEY,
  type WorkerHeartbeat,
} from '../common/worker-heartbeat'
import { JobsService, type QueueSnapshot } from '../jobs/jobs.service'
import { PrismaService } from '../prisma/prisma.service'

const WORKER_ONLINE_MS = 30_000
const STALLED_DOWNLOAD_MS = 5 * 60_000

export interface SystemStatus {
  time: string
  uptimeSec: number
  memoryRssBytes: number
  nodeVersion: string
  database: { ok: boolean; latencyMs: number }
  redis: { ok: boolean; latencyMs: number }
  worker: {
    online: boolean
    ageMs: number | null
    heartbeat: WorkerHeartbeat | null
  }
  queues: QueueSnapshot
  tasks: {
    total: number
    byState: Record<TaskState, number>
    stalledDownloads: number
    timedOut: number
  }
}

function emptyQueueCounts() {
  return { wait: 0, active: 0, completed: 0, failed: 0, delayed: 0, paused: 0 }
}

function emptyQueues(): QueueSnapshot {
  return {
    acquisition: emptyQueueCounts(),
    transcode: emptyQueueCounts(),
    maintenance: emptyQueueCounts(),
  }
}

function emptyTaskCounts(): Record<TaskState, number> {
  return Object.values(TaskState).reduce(
    (counts, state) => {
      counts[state] = 0
      return counts
    },
    {} as Record<TaskState, number>,
  )
}

function parseHeartbeat(raw: string | null): WorkerHeartbeat | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<WorkerHeartbeat>
    if (
      typeof value.pid !== 'number' ||
      typeof value.startedAt !== 'string' ||
      typeof value.updatedAt !== 'string' ||
      !Array.isArray(value.queues) ||
      typeof value.jobsCompleted !== 'number' ||
      typeof value.jobsFailed !== 'number'
    ) {
      return null
    }
    return {
      pid: value.pid,
      startedAt: value.startedAt,
      updatedAt: value.updatedAt,
      queues: value.queues.filter((queue): queue is string => typeof queue === 'string'),
      jobsCompleted: value.jobsCompleted,
      jobsFailed: value.jobsFailed,
    }
  } catch {
    return null
  }
}

@Injectable()
export class ObservabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
  ) {}

  async getStatus(): Promise<SystemStatus> {
    const dbStarted = performance.now()
    let databaseOk = true
    try {
      await this.prisma.$queryRaw`SELECT 1`
    } catch {
      databaseOk = false
    }
    const databaseLatencyMs = Math.max(0, Math.round(performance.now() - dbStarted))

    const redisStarted = performance.now()
    let redisOk = true
    try {
      await this.jobs.redis.ping()
    } catch {
      redisOk = false
    }
    const redisLatencyMs = Math.max(0, Math.round(performance.now() - redisStarted))

    const [queues, groups, total, stalledDownloads, timedOut, rawHeartbeat] = await Promise.all([
      this.jobs.getQueueCounts().catch(() => emptyQueues()),
      this.prisma.downloadTask
        .groupBy({ by: ['state'], _count: { _all: true } })
        .catch(() => []),
      this.prisma.downloadTask.count().catch(() => 0),
      this.prisma.downloadTask
        .count({
          where: {
            state: TaskState.DOWNLOADING,
            updatedAt: { lt: new Date(Date.now() - STALLED_DOWNLOAD_MS) },
          },
        })
        .catch(() => 0),
      this.prisma.downloadTask
        .count({
          where: {
            state: TaskState.FAILED,
            error: { startsWith: TASK_TIMEOUT_PREFIX },
          },
        })
        .catch(() => 0),
      this.jobs.redis.get(WORKER_HEARTBEAT_KEY).catch(() => null),
    ])

    const byState = emptyTaskCounts()
    for (const group of groups) byState[group.state] = group._count._all

    const heartbeat = parseHeartbeat(rawHeartbeat)
    const ageMs = heartbeat
      ? Math.max(0, Date.now() - Date.parse(heartbeat.updatedAt))
      : null

    return {
      time: new Date().toISOString(),
      uptimeSec: Math.round(process.uptime()),
      memoryRssBytes: process.memoryUsage().rss,
      nodeVersion: process.version,
      database: { ok: databaseOk, latencyMs: databaseLatencyMs },
      redis: { ok: redisOk, latencyMs: redisLatencyMs },
      worker: {
        online: ageMs !== null && Number.isFinite(ageMs) && ageMs <= WORKER_ONLINE_MS,
        ageMs,
        heartbeat,
      },
      queues,
      tasks: {
        total,
        byState,
        stalledDownloads,
        timedOut,
      },
    }
  }
}
