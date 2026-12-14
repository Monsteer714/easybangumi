import { BadGatewayException, NotFoundException } from '@nestjs/common'
import { Queue } from 'bullmq'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcquisitionsService } from '../../src/acquisitions/acquisitions.service'
import type { CatalogImportService } from '../../src/catalog/catalog-import.service'
import type { QbSnapshotService } from '../../src/acquisitions/qb-snapshot.service'
import type {
  QbittorrentService,
  QbittorrentTorrent,
} from '../../src/acquisitions/qbittorrent.client'
import { QUEUE_NAMES } from '../../src/jobs/contracts'
import { JobsService } from '../../src/jobs/jobs.service'
import type { PrismaService } from '../../src/prisma/prisma.service'
import {
  createFeed,
  createPrisma,
  createRssItem,
  createTask,
  resetDatabase,
} from './helpers'

let prisma: PrismaService
let jobs: JobsService

beforeAll(async () => {
  prisma = await createPrisma()
  jobs = new JobsService()
  await jobs.redis.ping()
})

beforeEach(async () => {
  await resetDatabase(prisma)
  await jobs.redis.flushdb()
})

afterAll(async () => {
  await jobs?.onModuleDestroy()
  await prisma?.$disconnect()
})

function makeTorrent(hash: string, state: string): QbittorrentTorrent {
  return {
    hash,
    name: 'Test torrent',
    state,
    category: '',
    save_path: '/downloads',
    progress: 0,
    size: 0,
    downloaded: 0,
    uploaded: 0,
    dlspeed: 0,
    upspeed: 0,
    eta: 0,
    ratio: 0,
    num_seeds: 0,
    num_leechs: 0,
    added_on: 0,
    completion_on: 0,
  }
}

function makeAcquisitions() {
  const qbittorrent = {
    isEnabled: vi.fn(() => true),
    getTorrent: vi.fn(async (hash: string) => makeTorrent(hash, 'downloading')),
    pauseTorrent: vi.fn(async (_hash: string): Promise<void> => undefined),
    resumeTorrent: vi.fn(async (_hash: string): Promise<void> => undefined),
    deleteTorrent: vi.fn(
      async (_hash: string, _deleteFiles?: boolean): Promise<void> => undefined,
    ),
  }
  const service = new AcquisitionsService(
    prisma,
    jobs,
    {} as CatalogImportService,
    qbittorrent as unknown as QbittorrentService,
    {} as QbSnapshotService,
  )
  return { service, qbittorrent }
}

async function expectAcquireJob(taskId: string): Promise<void> {
  const queue = new Queue(QUEUE_NAMES.acquisition, { connection: jobs.redis })
  try {
    await expect(queue.getJob(`acquire-${taskId}`)).resolves.toBeDefined()
  } finally {
    await queue.close()
  }
}

async function expectNoAcquireJob(taskId: string): Promise<void> {
  const queue = new Queue(QUEUE_NAMES.acquisition, { connection: jobs.redis })
  try {
    await expect(queue.getJob(`acquire-${taskId}`)).resolves.toBeUndefined()
  } finally {
    await queue.close()
  }
}

describe('Acquisitions batch integration', () => {
  it('deletes tasks transactionally and keeps qBittorrent failures', async () => {
    const feed = await createFeed(prisma)
    const deleted = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: 'a'.repeat(40),
    })
    const kept = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: 'b'.repeat(40),
    })
    const deletedItem = await createRssItem(prisma, {
      feedId: feed.id,
      taskId: deleted.id,
      state: 'TASK_CREATED',
    })
    const keptItem = await createRssItem(prisma, {
      feedId: feed.id,
      taskId: kept.id,
      state: 'TASK_CREATED',
    })
    const { service, qbittorrent } = makeAcquisitions()
    qbittorrent.deleteTorrent.mockImplementation(async (hash: string) => {
      if (hash === 'b'.repeat(40)) {
        throw new BadGatewayException('qBittorrent is unavailable')
      }
    })

    const result = await service.batchTasks({
      action: 'delete',
      ids: [deleted.id, kept.id, 'missing-task'],
    })

    expect(result).toMatchObject({
      action: 'delete',
      requested: 3,
      succeeded: 2,
      failed: 1,
    })
    expect(result.results[0]).toMatchObject({
      id: deleted.id,
      ok: true,
      deleted: true,
    })
    expect(result.results[1]).toMatchObject({
      id: kept.id,
      ok: false,
      code: 'QB_FAILED',
      message: 'Could not remove the torrent from qBittorrent',
    })
    expect(result.results[2]).toMatchObject({
      id: 'missing-task',
      ok: true,
      deleted: true,
      alreadyDone: true,
    })
    expect(qbittorrent.deleteTorrent).toHaveBeenCalledWith('a'.repeat(40), false)
    expect(qbittorrent.deleteTorrent).toHaveBeenCalledWith('b'.repeat(40), false)

    await expect(
      prisma.downloadTask.findUnique({ where: { id: deleted.id } }),
    ).resolves.toBeNull()
    const ignoredItem = await prisma.rssItem.findUniqueOrThrow({
      where: { id: deletedItem.id },
    })
    expect(ignoredItem.state).toBe('IGNORED')
    expect(ignoredItem.taskId).toBeNull()
    expect(ignoredItem.error).toBe('Task deleted by admin')

    await expect(
      prisma.downloadTask.findUnique({ where: { id: kept.id } }),
    ).resolves.not.toBeNull()
    const untouchedItem = await prisma.rssItem.findUniqueOrThrow({
      where: { id: keptItem.id },
    })
    expect(untouchedItem.state).toBe('TASK_CREATED')
    expect(untouchedItem.taskId).toBe(kept.id)

    await expect(jobs.isTaskCancelled(deleted.id)).resolves.toBe(true)
    await expect(jobs.isTaskCancelled(kept.id)).resolves.toBe(false)
  })

  it('pauses and resumes mixed torrent states with per-item results', async () => {
    const active = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: '1'.repeat(40),
    })
    const stopped = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: '2'.repeat(40),
    })
    const gone = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: '3'.repeat(40),
    })
    const { service, qbittorrent } = makeAcquisitions()
    qbittorrent.getTorrent.mockImplementation(async (hash: string) => {
      if (hash === '1'.repeat(40)) return makeTorrent(hash, 'downloading')
      if (hash === '2'.repeat(40)) return makeTorrent(hash, 'stoppedDL')
      throw new NotFoundException(`Torrent ${hash.slice(0, 8)} not found`)
    })

    const paused = await service.batchTasks({
      action: 'pause',
      ids: [active.id, stopped.id, gone.id],
    })

    expect(paused).toMatchObject({ requested: 3, succeeded: 2, failed: 1 })
    expect(paused.results[0]).toMatchObject({
      id: active.id,
      ok: true,
      paused: true,
    })
    expect(paused.results[0]?.alreadyDone).toBeUndefined()
    expect(paused.results[1]).toMatchObject({
      id: stopped.id,
      ok: true,
      paused: true,
      alreadyDone: true,
    })
    expect(paused.results[2]).toMatchObject({
      id: gone.id,
      ok: false,
      code: 'NO_TORRENT',
    })
    expect(qbittorrent.pauseTorrent).toHaveBeenCalledTimes(1)
    expect(qbittorrent.pauseTorrent).toHaveBeenCalledWith('1'.repeat(40))
    expect(qbittorrent.resumeTorrent).not.toHaveBeenCalled()

    const resumed = await service.batchTasks({
      action: 'resume',
      ids: [active.id, stopped.id],
    })

    expect(resumed).toMatchObject({ requested: 2, succeeded: 2, failed: 0 })
    expect(resumed.results[0]).toMatchObject({
      id: active.id,
      ok: true,
      paused: false,
      alreadyDone: true,
    })
    expect(resumed.results[1]).toMatchObject({
      id: stopped.id,
      ok: true,
      paused: false,
    })
    expect(qbittorrent.resumeTorrent).toHaveBeenCalledTimes(1)
    expect(qbittorrent.resumeTorrent).toHaveBeenCalledWith('2'.repeat(40))
  })

  it('enqueues acquire jobs for batch start and retry', async () => {
    const queued = await createTask(prisma, { state: 'QUEUED' })
    const repair = await createTask(prisma, { state: 'QUEUED' })
    const failed = await createTask(prisma, {
      state: 'FAILED',
      progress: 55,
      error: 'boom',
    })
    const review = await createTask(prisma, {
      state: 'NEEDS_REVIEW',
      needsReview: true,
      progress: 33,
      error: 'needs review',
    })
    const ready = await createTask(prisma, { state: 'READY' })
    for (const task of [queued, repair, failed, review]) {
      await jobs.cancelTask(task.id)
    }
    const { service } = makeAcquisitions()

    const started = await service.batchTasks({
      action: 'start',
      ids: [queued.id, ready.id, failed.id],
    })

    expect(started).toMatchObject({ requested: 3, succeeded: 2, failed: 1 })
    expect(started.results[0]).toMatchObject({
      id: queued.id,
      ok: true,
      state: 'QUEUED',
    })
    expect(started.results[0]?.alreadyDone).toBeUndefined()
    expect(started.results[1]).toMatchObject({
      id: ready.id,
      ok: true,
      state: 'READY',
      alreadyDone: true,
    })
    expect(started.results[2]).toMatchObject({
      id: failed.id,
      ok: false,
      code: 'INVALID_STATE',
    })
    await expect(jobs.isTaskCancelled(queued.id)).resolves.toBe(false)
    await expectAcquireJob(queued.id)
    await expectNoAcquireJob(ready.id)
    await expectNoAcquireJob(failed.id)

    const retried = await service.batchTasks({
      action: 'retry',
      ids: [failed.id, review.id, repair.id, ready.id],
    })

    expect(retried).toMatchObject({ requested: 4, succeeded: 3, failed: 1 })
    expect(retried.results[0]).toMatchObject({
      id: failed.id,
      ok: true,
      state: 'QUEUED',
    })
    expect(retried.results[0]?.alreadyDone).toBeUndefined()
    expect(retried.results[1]).toMatchObject({
      id: review.id,
      ok: true,
      state: 'QUEUED',
    })
    expect(retried.results[2]).toMatchObject({
      id: repair.id,
      ok: true,
      state: 'QUEUED',
      alreadyDone: true,
    })
    expect(retried.results[3]).toMatchObject({
      id: ready.id,
      ok: false,
      code: 'INVALID_STATE',
    })

    const failedAfter = await prisma.downloadTask.findUniqueOrThrow({
      where: { id: failed.id },
    })
    expect(failedAfter).toMatchObject({
      state: 'QUEUED',
      progress: 0,
      error: null,
    })
    const reviewAfter = await prisma.downloadTask.findUniqueOrThrow({
      where: { id: review.id },
    })
    expect(reviewAfter).toMatchObject({
      state: 'QUEUED',
      progress: 0,
      error: null,
      needsReview: true,
    })
    await expect(
      prisma.downloadTask.findUniqueOrThrow({ where: { id: repair.id } }),
    ).resolves.toMatchObject({ state: 'QUEUED' })
    await expect(
      prisma.downloadTask.findUniqueOrThrow({ where: { id: ready.id } }),
    ).resolves.toMatchObject({ state: 'READY' })

    for (const task of [failed, review, repair]) {
      await expect(jobs.isTaskCancelled(task.id)).resolves.toBe(false)
      await expectAcquireJob(task.id)
    }
    await expectNoAcquireJob(ready.id)
  })
})
