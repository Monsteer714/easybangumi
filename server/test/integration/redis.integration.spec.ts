import { Queue, Worker } from 'bullmq'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_MS } from '../../src/common/worker-heartbeat'
import { QUEUE_NAMES } from '../../src/jobs/contracts'
import { JobsService } from '../../src/jobs/jobs.service'
import { ObservabilityService } from '../../src/observability/observability.service'
import type { PrismaService } from '../../src/prisma/prisma.service'
import { createPrisma, deferred, resetDatabase, waitFor } from './helpers'

let jobs: JobsService
let prisma: PrismaService

beforeAll(async () => {
  jobs = new JobsService()
  await jobs.redis.ping()
  prisma = await createPrisma()
})

beforeEach(async () => {
  await jobs.redis.flushdb()
  await resetDatabase(prisma)
})

afterAll(async () => {
  await jobs?.onModuleDestroy()
  await prisma?.$disconnect()
})

describe('Redis integration', () => {
  it('keeps one job per stable job id', async () => {
    await jobs.enqueueAcquire('task-1')
    await jobs.enqueueAcquire('task-1')
    await jobs.enqueueTranscode('task-1', 'episode-1', '/tmp/source.mkv')
    await jobs.enqueueTranscode('task-1', 'episode-1', '/tmp/source.mkv')

    const acquisition = new Queue(QUEUE_NAMES.acquisition, {
      connection: jobs.redis,
    })
    const transcode = new Queue(QUEUE_NAMES.transcode, {
      connection: jobs.redis,
    })
    try {
      const acquireJob = await acquisition.getJob('acquire-task-1')
      const transcodeJob = await transcode.getJob('transcode-task-1')
      expect(acquireJob?.data).toEqual({ taskId: 'task-1' })
      expect(transcodeJob?.data).toMatchObject({
        taskId: 'task-1',
        episodeId: 'episode-1',
        sourcePath: '/tmp/source.mkv',
      })

      const acquireJobs = await acquisition.getJobs(['waiting', 'delayed', 'active'])
      expect(acquireJobs.filter((job) => job.id === 'acquire-task-1')).toHaveLength(1)
    } finally {
      await acquisition.close()
      await transcode.close()
    }
  })

  it('enqueues deterministic bangumi sync jobs with attempts disabled at the queue level', async () => {
    await jobs.enqueueBangumiSync(42)
    await jobs.enqueueBangumiSync(42)

    const bangumi = new Queue(QUEUE_NAMES.bangumi, { connection: jobs.redis })
    try {
      const job = await bangumi.getJob('bangumi-sync-42')
      expect(job?.id).toBe('bangumi-sync-42')
      expect(job?.data).toEqual({ outboxId: 42 })
      expect(job?.opts.attempts).toBe(1)
      const queued = await bangumi.getJobs(['waiting', 'delayed', 'active'])
      expect(queued.filter((candidate) => candidate.id === 'bangumi-sync-42')).toHaveLength(1)
      await expect(jobs.getQueueCounts()).resolves.not.toHaveProperty('bangumi')
    } finally {
      await bangumi.close()
    }
  })

  it('cancels waiting jobs and stores a TTL cancellation marker', async () => {
    await jobs.enqueueAcquire('task-2')
    await jobs.enqueueTranscode('task-2', 'episode-2', '/tmp/source.mkv')

    await jobs.cancelTask('task-2')

    const acquisition = new Queue(QUEUE_NAMES.acquisition, {
      connection: jobs.redis,
    })
    const transcode = new Queue(QUEUE_NAMES.transcode, {
      connection: jobs.redis,
    })
    try {
      await expect(acquisition.getJob('acquire-task-2')).resolves.toBeUndefined()
      await expect(transcode.getJob('transcode-task-2')).resolves.toBeUndefined()
    } finally {
      await acquisition.close()
      await transcode.close()
    }

    await expect(jobs.isTaskCancelled('task-2')).resolves.toBe(true)
    await expect(jobs.getCancelledTaskIds(['task-2', 'task-3'])).resolves.toEqual(
      new Set(['task-2']),
    )

    const keys = await jobs.redis.keys('easybangumi:cancel:*')
    expect(keys).toHaveLength(1)
    const ttl = await jobs.redis.pttl(keys[0] ?? '')
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(10 * 60_000)

    await jobs.clearTaskCancellation('task-2')
    await expect(jobs.isTaskCancelled('task-2')).resolves.toBe(false)
  })

  it('shares cancellation markers across service connections', async () => {
    const producer = new JobsService()
    const consumer = new JobsService()
    try {
      await producer.cancelTask('task-cross')
      await expect(consumer.isTaskCancelled('task-cross')).resolves.toBe(true)
    } finally {
      await Promise.all([producer.onModuleDestroy(), consumer.onModuleDestroy()])
    }
  })

  it('keeps an active job while recording cancellation', async () => {
    const acquisition = new Queue(QUEUE_NAMES.acquisition, {
      connection: jobs.redis,
    })
    const gate = deferred<void>()
    let started = false
    const worker = new Worker(
      QUEUE_NAMES.acquisition,
      async () => {
        started = true
        await gate.promise
      },
      { connection: jobs.redis },
    )

    try {
      await jobs.enqueueAcquire('task-active')
      await waitFor(() => started)
      const job = await acquisition.getJob('acquire-task-active')
      expect(job).not.toBeNull()
      await waitFor(async () => (await job?.getState()) === 'active')

      await jobs.cancelTask('task-active')

      await expect(acquisition.getJob('acquire-task-active')).resolves.not.toBeNull()
      await expect(jobs.isTaskCancelled('task-active')).resolves.toBe(true)

      gate.resolve()
      await waitFor(async () => {
        const current = await acquisition.getJob('acquire-task-active')
        if (!current) return false
        return String(await current.getState()) === 'completed'
      })
    } finally {
      gate.resolve()
      await worker.close()
      await acquisition.close()
    }
  })

  it('reports database/Redis health and a worker heartbeat', async () => {
    const heartbeat = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      queues: Object.values(QUEUE_NAMES),
      jobsCompleted: 2,
      jobsFailed: 1,
    }
    await jobs.redis.set(
      WORKER_HEARTBEAT_KEY,
      JSON.stringify(heartbeat),
      'PX',
      WORKER_HEARTBEAT_TTL_MS,
    )

    const observability = new ObservabilityService(prisma, jobs)
    const status = await observability.getStatus()
    expect(status.database.ok).toBe(true)
    expect(status.redis.ok).toBe(true)
    expect(status.worker.online).toBe(true)
    expect(status.worker.heartbeat?.jobsCompleted).toBe(2)

    const ttl = await jobs.redis.pttl(WORKER_HEARTBEAT_KEY)
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(WORKER_HEARTBEAT_TTL_MS)

    await jobs.redis.del(WORKER_HEARTBEAT_KEY)
    const offline = await observability.getStatus()
    expect(offline.worker.online).toBe(false)
  })
})
