import { BadGatewayException } from '@nestjs/common'
import { Queue } from 'bullmq'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcquisitionsService } from '../../src/acquisitions/acquisitions.service'
import type { CatalogImportService } from '../../src/catalog/catalog-import.service'
import type { IdentifyService } from '../../src/acquisitions/identify.service'
import type { QbSnapshotService } from '../../src/acquisitions/qb-snapshot.service'
import type { QbittorrentService } from '../../src/acquisitions/qbittorrent.client'
import type { RssService } from '../../src/acquisitions/rss.service'
import { AuthService } from '../../src/auth/auth.service'
import { QUEUE_NAMES } from '../../src/jobs/contracts'
import { JobsService } from '../../src/jobs/jobs.service'
import { LibraryService } from '../../src/library/library.service'
import type { TranscodeService } from '../../src/media/transcode.service'
import type { PrismaService } from '../../src/prisma/prisma.service'
import { PipelineService } from '../../src/worker/pipeline.service'
import {
  createAnime,
  createEpisode,
  createFeed,
  createPrisma,
  createRssItem,
  createTask,
  createUser,
  deferred,
  fakeJobs,
  resetDatabase,
  waitFor,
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

function makeAcquisitions(
  options: {
    deleteTorrent?: (hash: string, deleteFiles?: boolean) => Promise<void>
  } = {},
) {
  const qbittorrent = {
    isEnabled: vi.fn(() => true),
    deleteTorrent: vi.fn(options.deleteTorrent ?? (async () => undefined)),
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

function makePipeline(jobPort = fakeJobs(), transcode: Record<string, unknown> = {}) {
  return new PipelineService(
    prisma,
    {} as QbittorrentService,
    {} as QbSnapshotService,
    {} as IdentifyService,
    {} as CatalogImportService,
    {
      transcodeEpisode: vi.fn(async () => undefined),
      ...transcode,
    } as unknown as TranscodeService,
    {} as RssService,
    jobPort as unknown as JobsService,
  )
}

describe('PostgreSQL integration', () => {
  it('has a clean migration history and usable tables', async () => {
    const [failed] = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM "_prisma_migrations"
      WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL
    `
    const [applied] = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM "_prisma_migrations"
    `

    expect(failed?.count).toBe(0)
    expect(applied?.count).toBeGreaterThan(0)

    const user = await createUser(prisma)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: user.id } })).resolves.toMatchObject({
      id: user.id,
    })
  })

  it('enforces Bangumi schema uniqueness, outbox shape checks, and cascades', async () => {
    const user = await createUser(prisma)
    const anime = await createAnime(prisma)
    const episode = await createEpisode(prisma, { animeId: anime.id, bangumiEpisodeId: 9001 })
    const account = await prisma.bangumiAccount.create({
      data: {
        userId: user.id,
        bangumiUserId: 501,
        username: 'bangumi-user',
        accessTokenCiphertext: 'v1:token',
      },
    })
    const oauthState = await prisma.bangumiOAuthState.create({
      data: {
        stateHash: 'state-hash',
        userId: user.id,
        returnTo: '/',
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    expect(oauthState.stateHash).toBe('state-hash')

    const watched = await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'EPISODE_WATCHED',
        animeId: anime.id,
        episodeId: episode.id,
      },
    })
    expect(watched.seq).toBeGreaterThan(0)
    await expect(
      prisma.bangumiSyncOutbox.create({
        data: {
          accountId: account.id,
          kind: 'EPISODE_WATCHED',
          animeId: anime.id,
          episodeId: episode.id,
        },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.bangumiSyncOutbox.create({
        data: {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
        },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.bangumiSyncOutbox.update({ where: { seq: watched.seq }, data: { attempts: -1 } }),
    ).rejects.toThrow()
    await expect(
      createEpisode(prisma, { animeId: anime.id, number: 2, bangumiEpisodeId: 9001 }),
    ).rejects.toThrow()

    await prisma.bangumiAccount.delete({ where: { id: account.id } })
    await expect(
      prisma.bangumiSyncOutbox.findUnique({ where: { seq: watched.seq } }),
    ).resolves.toBeNull()
  })

  it('keeps one task when the same infohash is created concurrently', async () => {
    const infohash = 'a'.repeat(40)
    const magnet = `magnet:?xt=urn:btih:${infohash}`
    const { service } = makeAcquisitions()

    const [first, second] = await Promise.all([
      service.createMagnet({ magnet }),
      service.createMagnet({ magnet }),
    ])

    expect(first.id).toBe(second.id)
    const tasks = await prisma.downloadTask.findMany({ where: { infohash } })
    expect(tasks).toHaveLength(1)

    const queue = new Queue(QUEUE_NAMES.acquisition, { connection: jobs.redis })
    try {
      await expect(queue.getJob(`acquire-${first.id}`)).resolves.toBeDefined()
    } finally {
      await queue.close()
    }
  })

  it('deletes a task, marks its RSS item ignored, and cancels queued work', async () => {
    const feed = await createFeed(prisma)
    const task = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: 'b'.repeat(40),
    })
    const item = await createRssItem(prisma, {
      feedId: feed.id,
      taskId: task.id,
      state: 'TASK_CREATED',
    })
    await jobs.enqueueAcquire(task.id)
    await jobs.enqueueTranscode(task.id, 'episode-1', '/tmp/source.mkv')
    const { service, qbittorrent } = makeAcquisitions()

    await service.deleteTask(task.id)

    expect(qbittorrent.deleteTorrent).toHaveBeenCalledWith('b'.repeat(40), false)
    await expect(prisma.downloadTask.findUnique({ where: { id: task.id } })).resolves.toBeNull()

    const rssItem = await prisma.rssItem.findUniqueOrThrow({ where: { id: item.id } })
    expect(rssItem.state).toBe('IGNORED')
    expect(rssItem.taskId).toBeNull()
    await expect(jobs.isTaskCancelled(task.id)).resolves.toBe(true)

    const acquisition = new Queue(QUEUE_NAMES.acquisition, {
      connection: jobs.redis,
    })
    const transcode = new Queue(QUEUE_NAMES.transcode, {
      connection: jobs.redis,
    })
    try {
      await expect(acquisition.getJob(`acquire-${task.id}`)).resolves.toBeUndefined()
      await expect(transcode.getJob(`transcode-${task.id}`)).resolves.toBeUndefined()
    } finally {
      await acquisition.close()
      await transcode.close()
    }
  })

  it('keeps the task and clears cancellation when qBittorrent deletion fails', async () => {
    const feed = await createFeed(prisma)
    const task = await createTask(prisma, {
      state: 'DOWNLOADING',
      infohash: 'c'.repeat(40),
    })
    const item = await createRssItem(prisma, {
      feedId: feed.id,
      taskId: task.id,
      state: 'TASK_CREATED',
    })
    await jobs.enqueueAcquire(task.id)
    const { service } = makeAcquisitions({
      deleteTorrent: async () => {
        throw new BadGatewayException('qBittorrent is unavailable')
      },
    })

    await expect(service.deleteTask(task.id)).rejects.toBeInstanceOf(BadGatewayException)

    await expect(prisma.downloadTask.findUnique({ where: { id: task.id } })).resolves.not.toBeNull()
    const rssItem = await prisma.rssItem.findUniqueOrThrow({ where: { id: item.id } })
    expect(rssItem.state).toBe('TASK_CREATED')
    expect(rssItem.taskId).toBe(task.id)
    await expect(jobs.isTaskCancelled(task.id)).resolves.toBe(false)
  })

  it('resets stale transcoding rows and re-enqueues acquisition', async () => {
    const stale = await createTask(prisma, { state: 'TRANSCODING' })
    const fresh = await createTask(prisma, { state: 'TRANSCODING' })
    const queued = await createTask(prisma, { state: 'QUEUED' })
    await prisma.downloadTask.update({
      where: { id: stale.id },
      data: { updatedAt: new Date(Date.now() - 7 * 60 * 60_000) },
    })
    const jobPort = fakeJobs()
    const pipeline = makePipeline(jobPort)

    await pipeline.reconcileQueuedTasks()

    const staleAfter = await prisma.downloadTask.findUniqueOrThrow({
      where: { id: stale.id },
    })
    expect(staleAfter.state).toBe('QUEUED')
    expect(staleAfter.progress).toBe(0)
    expect(staleAfter.error).toContain('Recovered stale transcoding task')
    await expect(
      prisma.downloadTask.findUniqueOrThrow({ where: { id: fresh.id } }),
    ).resolves.toMatchObject({ state: 'TRANSCODING' })
    expect(jobPort.enqueueAcquire).toHaveBeenCalledWith(stale.id)
    expect(jobPort.enqueueAcquire).toHaveBeenCalledWith(queued.id)
  })

  it('ignores a stale transcode delivery after the task returned to QUEUED', async () => {
    const task = await createTask(prisma, { state: 'QUEUED' })
    const transcode = { transcodeEpisode: vi.fn(async () => undefined) }
    const pipeline = makePipeline(fakeJobs(), transcode)

    await pipeline.processTranscode(task.id, 'episode-1', '/tmp/source.mkv')

    expect(transcode.transcodeEpisode).not.toHaveBeenCalled()
    await expect(
      prisma.downloadTask.findUniqueOrThrow({ where: { id: task.id } }),
    ).resolves.toMatchObject({ state: 'QUEUED' })
  })

  it('does not overwrite a newer READY state with an older transcode result', async () => {
    const task = await createTask(prisma, { state: 'TRANSCODING' })
    const gate = deferred<void>()
    const transcode = { transcodeEpisode: vi.fn(() => gate.promise) }
    const pipeline = makePipeline(fakeJobs(), transcode)

    const run = pipeline.processTranscode(task.id, 'episode-1', '/tmp/source.mkv')
    await waitFor(() => transcode.transcodeEpisode.mock.calls.length === 1)
    await prisma.downloadTask.update({
      where: { id: task.id },
      data: { state: 'READY', progress: 100 },
    })
    gate.resolve()
    await run

    await expect(
      prisma.downloadTask.findUniqueOrThrow({ where: { id: task.id } }),
    ).resolves.toMatchObject({ state: 'READY', progress: 100 })
  })

  it('claims an invite only once under concurrent registration', async () => {
    const admin = await createUser(prisma)
    const auth = new AuthService(prisma)
    const invite = await auth.createInvite(admin.id)

    const results = await Promise.allSettled([
      auth.registerWithInvite(invite.code, 'invitee1', 'password123', 'Invitee One', {
        ip: '10.0.0.1',
      }),
      auth.registerWithInvite(invite.code, 'invitee2', 'password123', 'Invitee Two', {
        ip: '10.0.0.2',
      }),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    await expect(
      prisma.user.count({
        where: { username: { in: ['invitee1', 'invitee2'] } },
      }),
    ).resolves.toBe(1)

    const usedInvite = await prisma.invite.findFirstOrThrow({
      where: { usedAt: { not: null } },
    })
    expect(usedInvite.usedById).not.toBeNull()
    await expect(
      prisma.session.count({ where: { userId: usedInvite.usedById ?? '' } }),
    ).resolves.toBe(1)
  })

  it('rejects and removes an expired session', async () => {
    const user = await createUser(prisma)
    const auth = new AuthService(prisma)
    const { token } = await auth.createSession(user.id)
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    })

    await expect(auth.validateSession(token)).resolves.toBeNull()
    await expect(prisma.session.count({ where: { userId: user.id } })).resolves.toBe(0)
  })

  it('keeps the newest progress when an older write arrives late', async () => {
    const user = await createUser(prisma)
    const anime = await createAnime(prisma)
    const episode = await createEpisode(prisma, { animeId: anime.id, number: 1 })
    const library = new LibraryService(prisma)

    await library.updateProgress(user.id, episode.id, {
      positionSec: 30,
      durationSec: 100,
      completed: false,
      clientUpdatedAt: new Date('2026-01-02T00:00:00Z'),
    })
    await library.updateProgress(user.id, episode.id, {
      positionSec: 10,
      durationSec: 100,
      completed: false,
      clientUpdatedAt: new Date('2026-01-01T00:00:00Z'),
    })

    const rows = await prisma.watchProgress.findMany({
      where: { userId: user.id, episodeId: episode.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.positionSec).toBe(30)
  })
})
