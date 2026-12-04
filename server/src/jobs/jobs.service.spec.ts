import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Queue } from 'bullmq'
import { JOB_NAMES, QUEUE_NAMES } from './contracts'
import { JobsService } from './jobs.service'

interface FakeJob {
  id: string
  name: string
  data: unknown
  state: string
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
    readonly on = vi.fn()
    readonly quit = vi.fn(async () => undefined)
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
})
