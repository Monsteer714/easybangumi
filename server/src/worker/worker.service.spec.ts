import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BangumiSyncService } from '../bangumi/bangumi-sync.service'
import { JOB_NAMES, QUEUE_NAMES } from '../jobs/contracts'
import type { JobsService } from '../jobs/jobs.service'
import type { PipelineService } from './pipeline.service'
import { WorkerService } from './worker.service'

interface FakeWorker {
  name: string
  processor: (job: { name: string; data: Record<string, unknown> }) => Promise<unknown>
  options: Record<string, unknown>
  on: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

vi.mock('bullmq', () => {
  class MockWorker implements FakeWorker {
    static readonly instances: MockWorker[] = []
    readonly name: string
    readonly processor: FakeWorker['processor']
    readonly options: Record<string, unknown>
    readonly on = vi.fn()
    readonly close = vi.fn(async () => undefined)

    constructor(
      name: string,
      processor: FakeWorker['processor'],
      options: Record<string, unknown>,
    ) {
      this.name = name
      this.processor = processor
      this.options = options
      MockWorker.instances.push(this)
    }
  }

  return { Worker: MockWorker }
})

function createService() {
  const jobs = { redis: { marker: 'redis' } }
  const pipeline = {
    reconcileQueuedTasks: vi.fn(async () => undefined),
    monitorDownloads: vi.fn(async () => undefined),
    processAcquire: vi.fn(async () => undefined),
    processTranscode: vi.fn(async () => undefined),
    processRss: vi.fn(async () => undefined),
  }
  const bangumiSync = {
    processOutbox: vi.fn(async () => undefined),
    sweep: vi.fn(async () => ({ recovered: 0, requeued: 0 })),
  }
  const service = new WorkerService(
    jobs as unknown as JobsService,
    pipeline as unknown as PipelineService,
    bangumiSync as unknown as BangumiSyncService,
  )
  return { service, jobs, pipeline, bangumiSync }
}

describe('WorkerService bangumi worker', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { Worker } = await import('bullmq')
    ;(Worker as unknown as { instances: FakeWorker[] }).instances.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts a serialized bangumi consumer and sweeps at startup and every 60 seconds', async () => {
    const { service, jobs, bangumiSync } = createService()

    await service.start()

    const all = (await import('bullmq')).Worker as unknown as { instances: FakeWorker[] }
    expect(all.instances.map((worker) => worker.name)).toEqual([
      QUEUE_NAMES.acquisition,
      QUEUE_NAMES.transcode,
      QUEUE_NAMES.maintenance,
      QUEUE_NAMES.bangumi,
    ])
    const bangumi = all.instances.find((worker) => worker.name === QUEUE_NAMES.bangumi)
    expect(bangumi?.options).toMatchObject({
      connection: jobs.redis,
      concurrency: 1,
    })
    expect(bangumiSync.sweep).toHaveBeenCalledTimes(1)

    await bangumi?.processor({
      name: JOB_NAMES.bangumiSync,
      data: { outboxId: 7 },
    })
    expect(bangumiSync.processOutbox).toHaveBeenCalledWith(7)

    await bangumi?.processor({ name: 'other-job', data: { outboxId: 8 } })
    expect(bangumiSync.processOutbox).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(bangumiSync.sweep).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(bangumiSync.sweep).toHaveBeenCalledTimes(3)

    await service.onApplicationShutdown()
    for (const worker of all.instances) {
      expect(worker.close).toHaveBeenCalledTimes(1)
    }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(bangumiSync.sweep).toHaveBeenCalledTimes(3)
  })

  it('logs sweep failures and keeps the periodic sweep alive', async () => {
    const { service, bangumiSync } = createService()
    bangumiSync.sweep.mockRejectedValueOnce(new Error('database down'))

    await service.start()
    await Promise.resolve()
    await Promise.resolve()

    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining('Bangumi outbox sweep failed: database down'),
    )

    await vi.advanceTimersByTimeAsync(60_000)
    expect(bangumiSync.sweep).toHaveBeenCalledTimes(2)
    await service.onApplicationShutdown()
  })
})
