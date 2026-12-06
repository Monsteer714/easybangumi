import { TaskState } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { WORKER_HEARTBEAT_KEY } from '../common/worker-heartbeat'
import type { JobsService, QueueSnapshot } from '../jobs/jobs.service'
import type { PrismaService } from '../prisma/prisma.service'
import { ObservabilityService } from './observability.service'

function queueSnapshot(): QueueSnapshot {
  return {
    acquisition: { wait: 2, active: 3, completed: 10, failed: 1, delayed: 0, paused: 0 },
    transcode: { wait: 0, active: 1, completed: 4, failed: 0, delayed: 0, paused: 0 },
    maintenance: { wait: 0, active: 0, completed: 8, failed: 0, delayed: 0, paused: 0 },
  }
}

function makeService(heartbeat: string | null = null) {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    downloadTask: {
      groupBy: vi.fn().mockResolvedValue([
        { state: TaskState.READY, _count: { _all: 3 } },
        { state: TaskState.FAILED, _count: { _all: 2 } },
      ]),
      count: vi.fn(async (args?: { where?: { state?: TaskState } }) => {
        if (!args?.where) return 5
        if (args.where.state === TaskState.DOWNLOADING) return 1
        if (args.where.state === TaskState.FAILED) return 2
        return 0
      }),
    },
  }
  const jobs = {
    getQueueCounts: vi.fn().mockResolvedValue(queueSnapshot()),
    redis: {
      ping: vi.fn().mockResolvedValue('PONG'),
      get: vi.fn().mockResolvedValue(heartbeat),
    },
  }
  return {
    service: new ObservabilityService(
      prisma as unknown as PrismaService,
      jobs as unknown as JobsService,
    ),
    prisma,
    jobs,
  }
}

describe('ObservabilityService', () => {
  it('reports queue, task, database, and worker health', async () => {
    const now = new Date().toISOString()
    const { service } = makeService(
      JSON.stringify({
        pid: 123,
        startedAt: now,
        updatedAt: now,
        queues: ['acquisition', 'transcode', 'maintenance'],
        jobsCompleted: 9,
        jobsFailed: 1,
      }),
    )

    const status = await service.getStatus()

    expect(status.database.ok).toBe(true)
    expect(status.redis.ok).toBe(true)
    expect(status.worker.online).toBe(true)
    expect(status.worker.heartbeat?.jobsCompleted).toBe(9)
    expect(status.queues.acquisition.active).toBe(3)
    expect(status.tasks.total).toBe(5)
    expect(status.tasks.byState[TaskState.READY]).toBe(3)
    expect(status.tasks.byState[TaskState.FAILED]).toBe(2)
    expect(status.tasks.stalledDownloads).toBe(1)
    expect(status.tasks.timedOut).toBe(2)
  })

  it('marks the worker offline when the heartbeat is missing', async () => {
    const { service } = makeService(null)

    const status = await service.getStatus()

    expect(status.worker.online).toBe(false)
    expect(status.worker.ageMs).toBeNull()
  })

  it('keeps the status endpoint usable when database and Redis fail', async () => {
    const { service, prisma, jobs } = makeService(null)
    prisma.$queryRaw.mockRejectedValue(new Error('db down'))
    jobs.redis.ping.mockRejectedValue(new Error('redis down'))
    jobs.getQueueCounts.mockRejectedValue(new Error('redis down'))

    const status = await service.getStatus()

    expect(status.database.ok).toBe(false)
    expect(status.redis.ok).toBe(false)
    expect(status.queues.acquisition.wait).toBe(0)
    expect(status.tasks.total).toBe(5)
    expect(jobs.redis.get).toHaveBeenCalledWith(WORKER_HEARTBEAT_KEY)
  })
})
