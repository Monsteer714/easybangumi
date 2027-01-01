import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BadRequestException } from '@nestjs/common'
import { Queue } from 'bullmq'
import { JOB_NAMES, QUEUE_NAMES } from './contracts'
import { JobsService } from './jobs.service'

interface FakeJob {
  id: string
  name: string
  data: unknown
  state: string
  returnvalue?: unknown
  failedReason?: string
  getState: () => Promise<string>
  remove: () => Promise<void>
}

interface FakeQueue {
  name: string
  jobs: Map<string, FakeJob>
  add: ReturnType<typeof vi.fn>
  getJob: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

vi.mock('bullmq', () => {
  class MockQueue {
    static readonly instances: unknown[] = []
    readonly name: string
    readonly jobs = new Map<string, FakeJob>()
    readonly add = vi.fn(
      async (name: string, data: unknown, options?: { jobId?: string }): Promise<FakeJob> => {
        const id = options?.jobId ?? `job-${this.jobs.size + 1}`
        const existing = this.jobs.get(id)
        if (existing) return existing
        const job: FakeJob = {
          id,
          name,
          data,
          state: 'waiting',
          getState: vi.fn(async () => job.state),
          remove: vi.fn(async () => {
            this.jobs.delete(id)
          }),
        }
        this.jobs.set(id, job)
        return job
      },
    )
    readonly getJob = vi.fn(async (id: string) => this.jobs.get(id) ?? null)
    readonly getJobCounts = vi.fn(async (...types: string[]) =>
      Object.fromEntries(types.map((type) => [type, type === 'wait' ? this.jobs.size : 0])),
    )
    readonly close = vi.fn(async () => undefined)

    constructor(name: string) {
      this.name = name
      MockQueue.instances.push(this)
    }
  }

  return { Queue: MockQueue }
})

vi.mock('ioredis', () => {
  class MockRedis {
    private readonly store = new Map<string, string>()
    readonly on = vi.fn()
    readonly quit = vi.fn(async () => undefined)
    readonly set = vi.fn(async (key: string, value: string) => {
      this.store.set(key, value)
      return 'OK'
    })
    readonly get = vi.fn(async (key: string) => this.store.get(key) ?? null)
    readonly del = vi.fn(async (key: string) => {
      const existed = this.store.delete(key)
      return existed ? 1 : 0
    })
    readonly mget = vi.fn(async (...args: Array<string | string[]>) =>
      args.flat().map((key) => this.store.get(key) ?? null),
    )
  }

  return { default: MockRedis }
})

function queues(): FakeQueue[] {
  return (Queue as unknown as { instances: FakeQueue[] }).instances
}

function findQueue(name: string): FakeQueue {
  const queue = queues().find((candidate) => candidate.name === name)
  if (!queue) throw new Error(`queue ${name} was not created`)
  return queue
}

describe('JobsService', () => {
  let service: JobsService

  beforeEach(() => {
    queues().length = 0
    service = new JobsService()
  })

  afterEach(async () => {
    await service.onModuleDestroy()
  })

  it('enqueues an acquire job only once while it is still pending', async () => {
    const acquisition = findQueue(QUEUE_NAMES.acquisition)

    await service.enqueueAcquire('task-1')
    await service.enqueueAcquire('task-1')

    expect(acquisition.add).toHaveBeenCalledTimes(1)
    expect(acquisition.add).toHaveBeenCalledWith(
      JOB_NAMES.acquire,
      { taskId: 'task-1' },
      expect.objectContaining({ jobId: 'acquire-task-1' }),
    )
  })

  it('reports normalized counts for every queue', async () => {
    await service.enqueueAcquire('task-1')

    const counts = await service.getQueueCounts()

    expect(counts.acquisition).toMatchObject({ wait: 1, active: 0, failed: 0 })
    expect(counts.transcode).toMatchObject({ wait: 0, active: 0, failed: 0 })
    expect(counts.maintenance).toMatchObject({ wait: 0, active: 0, failed: 0 })
    expect(counts).not.toHaveProperty('bangumi')
  })

  it('enqueues one transcode job per task and carries the task id', async () => {
    const transcode = findQueue(QUEUE_NAMES.transcode)

    await service.enqueueTranscode('task-1', 'episode-1', '/downloads/a.mkv')
    await service.enqueueTranscode('task-1', 'episode-1', '/downloads/a.mkv')

    expect(transcode.add).toHaveBeenCalledTimes(1)
    expect(transcode.add).toHaveBeenCalledWith(
      JOB_NAMES.transcode,
      { taskId: 'task-1', episodeId: 'episode-1', sourcePath: '/downloads/a.mkv' },
      expect.objectContaining({ jobId: 'transcode-task-1' }),
    )
  })

  it('allows two tasks for the same episode to have separate transcode jobs', async () => {
    const transcode = findQueue(QUEUE_NAMES.transcode)

    await service.enqueueTranscode('task-a', 'episode-1', '/downloads/a.mkv')
    await service.enqueueTranscode('task-b', 'episode-1', '/downloads/b.mkv')

    expect(transcode.add).toHaveBeenCalledTimes(2)
    expect(transcode.jobs.has('transcode-task-a')).toBe(true)
    expect(transcode.jobs.has('transcode-task-b')).toBe(true)
  })

  it('replaces a finished job so a retry creates fresh work', async () => {
    const acquisition = findQueue(QUEUE_NAMES.acquisition)

    await service.enqueueAcquire('task-1')
    const first = acquisition.jobs.get('acquire-task-1')
    if (!first) throw new Error('missing first job')
    first.state = 'failed'

    await service.enqueueAcquire('task-1')

    expect(first.remove).toHaveBeenCalledTimes(1)
    expect(acquisition.add).toHaveBeenCalledTimes(2)
    expect(acquisition.jobs.get('acquire-task-1')).not.toBe(first)
  })

  it('enqueues one stable bangumi sync job per outbox seq', async () => {
    const bangumi = findQueue(QUEUE_NAMES.bangumi)

    await service.enqueueBangumiSync(12)
    await service.enqueueBangumiSync(12)

    expect(bangumi.add).toHaveBeenCalledTimes(1)
    expect(bangumi.add).toHaveBeenCalledWith(
      JOB_NAMES.bangumiSync,
      { outboxId: 12 },
      expect.objectContaining({ attempts: 1, jobId: 'bangumi-sync-12' }),
    )
  })

  it('replaces a finished bangumi sync job so a retry creates fresh work', async () => {
    const bangumi = findQueue(QUEUE_NAMES.bangumi)

    await service.enqueueBangumiSync(7)
    const first = bangumi.jobs.get('bangumi-sync-7')
    if (!first) throw new Error('missing first job')
    first.state = 'failed'

    await service.enqueueBangumiSync(7)

    expect(first.remove).toHaveBeenCalledTimes(1)
    expect(bangumi.add).toHaveBeenCalledTimes(2)
    expect(bangumi.jobs.get('bangumi-sync-7')).not.toBe(first)
  })

  it('enqueues one stable RSS job per feed and limit', async () => {
    const maintenance = findQueue(QUEUE_NAMES.maintenance)

    const first = await service.enqueueRssSync('feed-1', 10)
    const second = await service.enqueueRssSync('feed-1', 10)

    expect(first).toBe('rss-sync-feed-1-10')
    expect(second).toBe(first)
    expect(maintenance.add).toHaveBeenCalledTimes(1)
    expect(maintenance.add).toHaveBeenCalledWith(
      JOB_NAMES.rssSync,
      { feedId: 'feed-1', limit: 10 },
      expect.objectContaining({ jobId: 'rss-sync-feed-1-10' }),
    )
  })

  it('uses all/all for the scheduled RSS sync id', async () => {
    const maintenance = findQueue(QUEUE_NAMES.maintenance)

    const jobId = await service.enqueueRssSync()

    expect(jobId).toBe('rss-sync-all-all')
    expect(maintenance.add).toHaveBeenCalledWith(
      JOB_NAMES.rssSync,
      {},
      expect.objectContaining({ jobId: 'rss-sync-all-all' }),
    )
  })

  it('does not duplicate an active RSS job', async () => {
    const maintenance = findQueue(QUEUE_NAMES.maintenance)

    await service.enqueueRssSync('feed-1', 10)
    const first = maintenance.jobs.get('rss-sync-feed-1-10')
    if (!first) throw new Error('missing first job')
    first.state = 'active'

    const jobId = await service.enqueueRssSync('feed-1', 10)

    expect(jobId).toBe('rss-sync-feed-1-10')
    expect(maintenance.add).toHaveBeenCalledTimes(1)
  })

  it('replaces a completed RSS job so a manual sync runs again', async () => {
    const maintenance = findQueue(QUEUE_NAMES.maintenance)

    await service.enqueueRssSync()
    const first = maintenance.jobs.get('rss-sync-all-all')
    if (!first) throw new Error('missing first job')
    first.state = 'completed'
    first.returnvalue = { feeds: [], created: 0, skipped: 0, review: 0, failed: 0 }

    const jobId = await service.enqueueRssSync()

    expect(jobId).toBe('rss-sync-all-all')
    expect(first.remove).toHaveBeenCalledTimes(1)
    expect(maintenance.add).toHaveBeenCalledTimes(2)
    expect(maintenance.jobs.get('rss-sync-all-all')).not.toBe(first)
  })

  it('reports the RSS job state and return value', async () => {
    const maintenance = findQueue(QUEUE_NAMES.maintenance)
    const summary = { feeds: [], created: 2, skipped: 1, review: 0, failed: 0 }

    await service.enqueueRssSync('feed-1', 5)
    const job = maintenance.jobs.get('rss-sync-feed-1-5')
    if (!job) throw new Error('missing job')

    await expect(service.getRssSyncJob('rss-sync-feed-1-5')).resolves.toEqual({
      id: 'rss-sync-feed-1-5',
      state: 'waiting',
    })

    job.state = 'completed'
    job.returnvalue = summary
    await expect(service.getRssSyncJob('rss-sync-feed-1-5')).resolves.toEqual({
      id: 'rss-sync-feed-1-5',
      state: 'completed',
      result: summary,
    })

    job.state = 'failed'
    job.failedReason = 'feed unavailable'
    await expect(service.getRssSyncJob('rss-sync-feed-1-5')).resolves.toEqual({
      id: 'rss-sync-feed-1-5',
      state: 'failed',
      error: 'feed unavailable',
    })
  })

  it('rejects a malformed RSS job id before lookup', async () => {
    const maintenance = findQueue(QUEUE_NAMES.maintenance)

    await expect(service.getRssSyncJob('not-a-job')).rejects.toBeInstanceOf(BadRequestException)
    expect(maintenance.getJob).not.toHaveBeenCalled()
  })

  it('returns null for an unknown RSS job id', async () => {
    await expect(service.getRssSyncJob('rss-sync-missing-all')).resolves.toBeNull()
  })

  it('marks a task cancelled and removes its waiting jobs', async () => {
    const acquisition = findQueue(QUEUE_NAMES.acquisition)
    await service.enqueueAcquire('task-1')

    await service.cancelTask('task-1')

    await expect(service.isTaskCancelled('task-1')).resolves.toBe(true)
    await expect(service.getCancelledTaskIds(['task-1', 'task-2'])).resolves.toEqual(
      new Set(['task-1']),
    )
    expect(acquisition.jobs.has('acquire-task-1')).toBe(false)

    await service.clearTaskCancellation('task-1')
    await expect(service.isTaskCancelled('task-1')).resolves.toBe(false)
  })

  it('keeps an active job but still records cancellation', async () => {
    const acquisition = findQueue(QUEUE_NAMES.acquisition)
    await service.enqueueAcquire('task-1')
    const job = acquisition.jobs.get('acquire-task-1')
    if (!job) throw new Error('missing acquire job')
    job.state = 'active'

    await service.cancelTask('task-1')

    expect(acquisition.jobs.has('acquire-task-1')).toBe(true)
    await expect(service.isTaskCancelled('task-1')).resolves.toBe(true)
  })
})
