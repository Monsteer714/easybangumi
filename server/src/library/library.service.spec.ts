import { BadRequestException, NotFoundException } from '@nestjs/common'
import { BangumiOutboxKind, BangumiOutboxState, LibraryStatus } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobsPort } from '../jobs/contracts'
import type { PrismaService } from '../prisma/prisma.service'
import {
  libraryListQuerySchema,
  progressHistoryQuerySchema,
  updateProgressSchema,
  upsertLibraryEntrySchema,
  type AnimeSummary,
  type EpisodeSummary,
} from './dto'
import { LibraryService } from './library.service'

const date = (iso: string): Date => new Date(iso)

const anime = (id: string, overrides: Partial<AnimeSummary> = {}): AnimeSummary => ({
  id,
  slug: `anime-${id}`,
  titleCn: `Anime ${id}`,
  titleJa: `アニメ ${id}`,
  titleRomaji: null,
  coverPath: null,
  year: 2026,
  season: 'SPRING',
  status: 'AIRING',
  totalEpisodes: 12,
  airedEpisodes: 6,
  rating: 8,
  genres: [],
  ...overrides,
})

const episode = (
  id: string,
  animeId: string,
  overrides: Partial<EpisodeSummary> = {},
): EpisodeSummary => ({
  id,
  animeId,
  number: 1,
  title: null,
  titleJa: null,
  durationSec: 1440,
  ...overrides,
})

function createPrismaMock() {
  const prisma = {
    anime: { findUnique: vi.fn() },
    episode: { findUnique: vi.fn() },
    libraryEntry: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      groupBy: vi.fn(),
    },
    watchProgress: {
      createMany: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
    },
    bangumiAccount: { findUnique: vi.fn() },
    bangumiSyncOutbox: {
      create: vi.fn(),
      createMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    $queryRaw: vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []),
    $transaction: vi.fn(),
  }
  prisma.$transaction.mockImplementation(async (callback: (tx: typeof prisma) => unknown) =>
    callback(prisma),
  )
  return prisma
}

describe('LibraryService', () => {
  let prisma: ReturnType<typeof createPrismaMock>
  let service: LibraryService

  beforeEach(() => {
    prisma = createPrismaMock()
    prisma.anime.findUnique.mockResolvedValue({ id: 'a1' })
    prisma.episode.findUnique.mockResolvedValue({ id: 'ep1', animeId: 'a1' })
    prisma.libraryEntry.findUnique.mockResolvedValue(null)
    prisma.libraryEntry.create.mockResolvedValue({
      animeId: 'a1',
      status: LibraryStatus.WATCHING,
      addedAt: date('2026-01-01T00:00:00Z'),
      updatedAt: date('2026-01-01T00:00:00Z'),
    })
    prisma.libraryEntry.updateMany.mockResolvedValue({ count: 0 })
    prisma.bangumiAccount.findUnique.mockResolvedValue(null)
    prisma.bangumiSyncOutbox.create.mockResolvedValue({ seq: 11 })
    prisma.bangumiSyncOutbox.createMany.mockResolvedValue({ count: 1 })
    prisma.bangumiSyncOutbox.findUnique.mockResolvedValue(null)
    prisma.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 0 })
    service = new LibraryService(prisma as unknown as PrismaService)
  })

  describe('progress', () => {
    interface StoredProgress {
      episodeId: string
      positionSec: number
      durationSec: number
      completed: boolean
      clientUpdatedAt: Date
      updatedAt: Date
    }

    interface ProgressCreateData {
      episodeId: string
      positionSec: number
      durationSec: number
      completed: boolean
      clientUpdatedAt: Date
    }

    interface ProgressUpdateArgs {
      where: { clientUpdatedAt?: { lt?: Date } }
      data: Partial<StoredProgress>
    }

    function mockProgressStore(initial?: StoredProgress) {
      let stored: StoredProgress | null = initial ? { ...initial } : null
      const writeAt = date('2026-01-03T00:00:00Z')

      prisma.watchProgress.findUnique.mockImplementation(async () =>
        stored ? { completed: stored.completed } : null,
      )
      prisma.watchProgress.createMany.mockImplementation(async (args: unknown) => {
        const { data } = args as { data: ProgressCreateData[] }
        if (stored) return { count: 0 }
        stored = { ...data[0], updatedAt: writeAt }
        return { count: 1 }
      })
      prisma.watchProgress.updateMany.mockImplementation(async (args: unknown) => {
        const { where, data } = args as ProgressUpdateArgs
        if (!stored) return { count: 0 }
        const incoming = where.clientUpdatedAt?.lt
        if (!(incoming instanceof Date) || stored.clientUpdatedAt.getTime() >= incoming.getTime()) {
          return { count: 0 }
        }
        stored = { ...stored, ...data, updatedAt: writeAt }
        return { count: 1 }
      })
      prisma.watchProgress.findUniqueOrThrow.mockImplementation(async () => {
        if (!stored) throw new Error('progress row missing')
        return {
          episodeId: stored.episodeId,
          positionSec: stored.positionSec,
          durationSec: stored.durationSec,
          completed: stored.completed,
          updatedAt: stored.updatedAt,
        }
      })

      return {
        get stored(): StoredProgress | null {
          return stored
        },
      }
    }

    function mockLinkedAccount(accountId = 'acct-1') {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: accountId })
    }

    it('clamps position into the episode duration and completes past 90%', async () => {
      mockProgressStore()

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 5000,
        durationSec: 1440,
        completed: false,
      })

      expect(prisma.watchProgress.createMany).toHaveBeenCalledWith({
        data: [
          {
            userId: 'u1',
            episodeId: 'ep1',
            positionSec: 1440,
            durationSec: 1440,
            completed: true,
            clientUpdatedAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        ],
        skipDuplicates: true,
      })
      expect(saved).toMatchObject({
        episodeId: 'ep1',
        positionSec: 1440,
        durationSec: 1440,
        completed: true,
      })
    })

    it('clamps negative positions to zero and keeps short episodes incomplete', async () => {
      mockProgressStore()

      await service.updateProgress('u1', 'ep1', {
        positionSec: -20,
        durationSec: 1000,
        completed: false,
      })

      expect(prisma.watchProgress.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [expect.objectContaining({ positionSec: 0, completed: false })],
        }),
      )
    })

    it('saves progress only when no library entry exists and creates no outbox', async () => {
      mockProgressStore()
      mockLinkedAccount()

      await service.updateProgress('u1', 'ep1', {
        positionSec: 1440,
        durationSec: 1440,
        completed: true,
      })

      expect(prisma.libraryEntry.create).not.toHaveBeenCalled()
      expect(prisma.libraryEntry.update).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.create).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    })

    it('completes explicitly or at exactly 90%', async () => {
      mockProgressStore()

      await service.updateProgress('u1', 'ep1', {
        positionSec: 10,
        durationSec: 1000,
        completed: true,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
      })
      expect(prisma.watchProgress.createMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: [expect.objectContaining({ completed: true })],
        }),
      )

      await service.updateProgress('u1', 'ep1', {
        positionSec: 900,
        durationSec: 1000,
        clientUpdatedAt: date('2026-01-01T00:00:01Z'),
      })
      expect(prisma.watchProgress.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ completed: true }),
        }),
      )

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 899,
        durationSec: 1000,
        clientUpdatedAt: date('2026-01-01T00:00:02Z'),
      })
      expect(saved.completed).toBe(false)
      expect(prisma.watchProgress.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ completed: false }),
        }),
      )
    })

    it('promotes WISH to WATCHING and queues collection before episode events', async () => {
      mockProgressStore({
        episodeId: 'ep1',
        positionSec: 100,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })
      mockLinkedAccount()
      prisma.libraryEntry.findUnique.mockResolvedValue({ status: LibraryStatus.WISH })
      prisma.libraryEntry.updateMany.mockResolvedValue({ count: 1 })

      await service.updateProgress('u1', 'ep1', {
        positionSec: 1440,
        durationSec: 1440,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
      })

      expect(prisma.libraryEntry.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', animeId: 'a1', status: LibraryStatus.WISH },
        data: { status: LibraryStatus.WATCHING },
      })
      expect(prisma.bangumiSyncOutbox.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          accountId: 'acct-1',
          kind: BangumiOutboxKind.COLLECTION_STATUS,
          animeId: 'a1',
          status: LibraryStatus.WATCHING,
          nextAttemptAt: expect.any(Date),
        }),
        select: { seq: true },
      })
      expect(prisma.bangumiSyncOutbox.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            accountId: 'acct-1',
            kind: BangumiOutboxKind.EPISODE_WATCHED,
            animeId: 'a1',
            episodeId: 'ep1',
            nextAttemptAt: expect.any(Date),
          }),
        ],
        skipDuplicates: true,
      })
      expect(prisma.bangumiSyncOutbox.create.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.bangumiSyncOutbox.createMany.mock.invocationCallOrder[0] ?? 0,
      )
    })

    it('promotes WISH locally without outbox when no Bangumi account is linked', async () => {
      mockProgressStore()
      prisma.libraryEntry.findUnique.mockResolvedValue({ status: LibraryStatus.WISH })
      prisma.libraryEntry.updateMany.mockResolvedValue({ count: 1 })

      await service.updateProgress('u1', 'ep1', { positionSec: 100, durationSec: 1440 })

      expect(prisma.libraryEntry.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', animeId: 'a1', status: LibraryStatus.WISH },
        data: { status: LibraryStatus.WATCHING },
      })
      expect(prisma.bangumiSyncOutbox.create).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    })

    it('queues one episode event only on the completed transition for an existing entry', async () => {
      mockProgressStore({
        episodeId: 'ep1',
        positionSec: 100,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })
      mockLinkedAccount()
      prisma.libraryEntry.findUnique.mockResolvedValue({ status: LibraryStatus.WATCHING })

      await service.updateProgress('u1', 'ep1', {
        positionSec: 1440,
        durationSec: 1440,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
      })
      await service.updateProgress('u1', 'ep1', {
        positionSec: 1300,
        durationSec: 1440,
        completed: true,
        clientUpdatedAt: date('2026-01-03T00:00:00Z'),
      })

      expect(prisma.libraryEntry.updateMany).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.create).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.createMany).toHaveBeenCalledTimes(1)
    })

    it('rejects unknown episodes', async () => {
      prisma.episode.findUnique.mockResolvedValue(null)

      await expect(
        service.updateProgress('u1', 'missing', { positionSec: 0, durationSec: 100 }),
      ).rejects.toBeInstanceOf(NotFoundException)
      expect(prisma.watchProgress.createMany).not.toHaveBeenCalled()
      expect(prisma.watchProgress.updateMany).not.toHaveBeenCalled()
      expect(prisma.libraryEntry.findUnique).not.toHaveBeenCalled()
    })

    it('does not let an older client write overwrite newer progress or create events', async () => {
      const store = mockProgressStore({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
        updatedAt: date('2026-01-02T00:00:00Z'),
      })
      mockLinkedAccount()

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 100,
        durationSec: 1440,
        completed: true,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
      })

      expect(prisma.watchProgress.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          episodeId: 'ep1',
          clientUpdatedAt: { lt: date('2026-01-01T00:00:00Z') },
        },
        data: {
          positionSec: 100,
          durationSec: 1440,
          completed: true,
          clientUpdatedAt: date('2026-01-01T00:00:00Z'),
        },
      })
      expect(saved).toEqual({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        updatedAt: date('2026-01-02T00:00:00Z'),
      })
      expect(store.stored?.positionSec).toBe(600)
      expect(prisma.libraryEntry.updateMany).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    })

    it('returns derived completion for stale legacy rows without rewriting them', async () => {
      const store = mockProgressStore({
        episodeId: 'ep1',
        positionSec: 900,
        durationSec: 1000,
        completed: false,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
        updatedAt: date('2026-01-02T00:00:00Z'),
      })
      mockLinkedAccount()

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 100,
        durationSec: 1000,
        completed: false,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
      })

      expect(saved).toMatchObject({
        positionSec: 900,
        durationSec: 1000,
        completed: true,
      })
      expect(store.stored?.completed).toBe(false)
      expect(prisma.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    })

    it('accepts a newer client write and stores its timestamp', async () => {
      const store = mockProgressStore({
        episodeId: 'ep1',
        positionSec: 100,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
      })

      expect(saved).toMatchObject({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
      })
      expect(store.stored?.positionSec).toBe(600)
      expect(store.stored?.clientUpdatedAt).toEqual(date('2026-01-02T00:00:00Z'))
      expect(prisma.libraryEntry.findUnique).toHaveBeenCalledWith({
        where: { userId_animeId: { userId: 'u1', animeId: 'a1' } },
        select: { status: true },
      })
      expect(prisma.libraryEntry.updateMany).not.toHaveBeenCalled()
    })

    it('treats an equal client timestamp as an idempotent repeated write', async () => {
      const timestamp = date('2026-01-02T00:00:00Z')
      mockProgressStore({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: timestamp,
        updatedAt: date('2026-01-02T00:00:00Z'),
      })
      mockLinkedAccount()

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 600,
        durationSec: 1440,
        completed: true,
        clientUpdatedAt: timestamp,
      })

      expect(saved.updatedAt).toEqual(date('2026-01-02T00:00:00Z'))
      expect(prisma.libraryEntry.updateMany).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    })
  })

  describe('list', () => {
    it('returns anime summaries with the latest progress per anime, newest first', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([
        {
          animeId: 'a1',
          status: LibraryStatus.WATCHING,
          addedAt: date('2026-01-01T00:00:00Z'),
          updatedAt: date('2026-01-01T00:00:00Z'),
          anime: anime('a1'),
        },
        {
          animeId: 'a2',
          status: LibraryStatus.DONE,
          addedAt: date('2026-01-01T00:00:00Z'),
          updatedAt: date('2026-01-05T00:00:00Z'),
          anime: anime('a2'),
        },
      ])
      prisma.watchProgress.findMany.mockResolvedValue([
        {
          episodeId: 'ep1',
          positionSec: 100,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-02T00:00:00Z'),
          episode: episode('ep1', 'a1', { number: 1 }),
        },
        {
          episodeId: 'ep3',
          positionSec: 200,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-03T00:00:00Z'),
          episode: episode('ep3', 'a2', { number: 1 }),
        },
        {
          episodeId: 'ep2',
          positionSec: 900,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-04T00:00:00Z'),
          episode: episode('ep2', 'a1', { number: 2 }),
        },
      ])

      const result = await service.list('u1', {})

      expect(result.map((entry) => entry.animeId)).toEqual(['a2', 'a1'])
      expect(result[1].latestProgress?.episodeId).toBe('ep2')
      expect(result[1].latestProgress?.episode.number).toBe(2)
      expect(result[0].latestProgress?.episodeId).toBe('ep3')
      expect(prisma.watchProgress.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'u1', episode: { animeId: { in: ['a1', 'a2'] } } },
        }),
      )
    })

    it('filters by status and skips progress queries for an empty library', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([])

      const result = await service.list('u1', { status: LibraryStatus.WISH })

      expect(result).toEqual([])
      expect(prisma.libraryEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u1', status: LibraryStatus.WISH } }),
      )
      expect(prisma.watchProgress.findMany).not.toHaveBeenCalled()
    })
  })

  describe('continueWatching', () => {
    it('dedupes by anime and sorts by the latest progress timestamp', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([{ animeId: 'a1' }, { animeId: 'a2' }])
      prisma.watchProgress.findMany.mockResolvedValue([
        {
          episodeId: 'ep1',
          positionSec: 100,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-02T00:00:00Z'),
          episode: { ...episode('ep1', 'a1', { number: 1 }), anime: anime('a1') },
        },
        {
          episodeId: 'ep2',
          positionSec: 300,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-06T00:00:00Z'),
          episode: { ...episode('ep2', 'a1', { number: 2 }), anime: anime('a1') },
        },
        {
          episodeId: 'ep3',
          positionSec: 200,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-04T00:00:00Z'),
          episode: { ...episode('ep3', 'a2', { number: 5 }), anime: anime('a2') },
        },
      ])

      const result = await service.continueWatching('u1')

      expect(result.map((item) => item.episodeId)).toEqual(['ep2', 'ep3'])
      expect(result[0].anime.id).toBe('a1')
      expect(result[0].episode.number).toBe(2)
      expect(result[1].anime.id).toBe('a2')
      expect(prisma.libraryEntry.findMany).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        select: { animeId: true },
      })
    })

    it('excludes an anime whose latest progress is completed', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([{ animeId: 'a1' }])
      prisma.watchProgress.findMany.mockResolvedValue([
        {
          episodeId: 'ep1',
          positionSec: 100,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-02T00:00:00Z'),
          episode: { ...episode('ep1', 'a1', { number: 1 }), anime: anime('a1') },
        },
        {
          episodeId: 'ep2',
          positionSec: 1440,
          durationSec: 1440,
          completed: true,
          updatedAt: date('2026-01-06T00:00:00Z'),
          episode: { ...episode('ep2', 'a1', { number: 2 }), anime: anime('a1') },
        },
      ])

      await expect(service.continueWatching('u1')).resolves.toEqual([])
    })

    it('excludes an anime whose latest progress is at or above 90%', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([{ animeId: 'a1' }])
      prisma.watchProgress.findMany.mockResolvedValue([
        {
          episodeId: 'ep1',
          positionSec: 900,
          durationSec: 1000,
          completed: false,
          updatedAt: date('2026-01-02T00:00:00Z'),
          episode: { ...episode('ep1', 'a1', { number: 1 }), anime: anime('a1') },
        },
      ])

      await expect(service.continueWatching('u1')).resolves.toEqual([])
    })

    it('excludes progress for an anime with no library entry', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([{ animeId: 'a1' }])
      prisma.watchProgress.findMany.mockResolvedValue([
        {
          episodeId: 'ep1',
          positionSec: 100,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-02T00:00:00Z'),
          episode: { ...episode('ep1', 'a1', { number: 1 }), anime: anime('a1') },
        },
        {
          episodeId: 'ep2',
          positionSec: 200,
          durationSec: 1440,
          completed: false,
          updatedAt: date('2026-01-06T00:00:00Z'),
          episode: { ...episode('ep2', 'a2', { number: 1 }), anime: anime('a2') },
        },
      ])

      const result = await service.continueWatching('u1')

      expect(result.map((item) => item.anime.id)).toEqual(['a1'])
    })
  })

  describe('history', () => {
    const historyRow = (
      episodeId: string,
      animeId: string,
      updatedAt: string,
      overrides: Partial<{
        positionSec: number
        durationSec: number
        completed: boolean
        episodeNumber: number
      }> = {},
    ) => ({
      episodeId,
      positionSec: overrides.positionSec ?? 120,
      durationSec: overrides.durationSec ?? 1440,
      completed: overrides.completed ?? false,
      updatedAt: date(updatedAt),
      animeId,
      episodeNumber: overrides.episodeNumber ?? 1,
      episodeTitle: null,
      episodeTitleJa: null,
      episodeDurationSec: 1440,
      slug: `anime-${animeId}`,
      titleCn: `Anime ${animeId}`,
      titleJa: `アニメ ${animeId}`,
      titleRomaji: null,
      coverPath: `/covers/${animeId}.jpg`,
      bannerCoverPath: `/banners/${animeId}.jpg`,
    })

    it('returns one latest row per anime without requiring a library entry', async () => {
      prisma.$queryRaw.mockResolvedValue([
        historyRow('ep6', 'a1', '2026-01-06T00:00:00Z', {
          positionSec: 1440,
          completed: true,
          episodeNumber: 6,
        }),
        historyRow('ep2', 'a2', '2026-01-02T00:00:00Z', { episodeNumber: 2 }),
      ])

      const result = await service.history('u1', { limit: 20 })

      expect(result.items).toEqual([
        {
          episodeId: 'ep6',
          positionSec: 1440,
          durationSec: 1440,
          completed: true,
          updatedAt: date('2026-01-06T00:00:00Z'),
          episode: {
            id: 'ep6',
            animeId: 'a1',
            number: 6,
            title: null,
            titleJa: null,
            durationSec: 1440,
          },
          anime: {
            id: 'a1',
            slug: 'anime-a1',
            titleCn: 'Anime a1',
            titleJa: 'アニメ a1',
            titleRomaji: null,
            coverPath: '/covers/a1.jpg',
            bannerCoverPath: '/banners/a1.jpg',
          },
        },
        expect.objectContaining({
          episodeId: 'ep2',
          anime: expect.objectContaining({ id: 'a2', slug: 'anime-a2' }),
          episode: expect.objectContaining({ id: 'ep2', animeId: 'a2', number: 2 }),
        }),
      ])
      expect(result.nextCursor).toBeNull()
      expect(prisma.libraryEntry.findMany).not.toHaveBeenCalled()
      const query = prisma.$queryRaw.mock.calls[0]?.[0] as { sql: string; values: unknown[] }
      expect(query.sql).toContain('DISTINCT ON (e."animeId")')
      expect(query.sql).toContain('ORDER BY e."animeId", wp."updatedAt" DESC')
      expect(query.sql).not.toContain('latest."animeId" <')
      expect(query.values).toEqual(['u1', 21])
    })

    it('derives completed from the 90% ratio for legacy rows', async () => {
      prisma.$queryRaw.mockResolvedValue([
        historyRow('ep1', 'a1', '2026-01-03T00:00:00Z', {
          positionSec: 900,
          durationSec: 1000,
          completed: false,
        }),
        historyRow('ep2', 'a1', '2026-01-02T00:00:00Z', {
          positionSec: 899,
          durationSec: 1000,
          completed: false,
        }),
      ])

      const result = await service.history('u1', { limit: 20 })

      expect(result.items.map((item) => [item.episodeId, item.completed])).toEqual([
        ['ep1', true],
        ['ep2', false],
      ])
    })

    it('paginates with a keyset cursor tied to updatedAt and animeId', async () => {
      const newer = historyRow('ep6', 'a1', '2026-01-06T00:00:00Z')
      const older = historyRow('ep2', 'a2', '2026-01-02T00:00:00Z')
      prisma.$queryRaw.mockResolvedValueOnce([newer, older])

      const first = await service.history('u1', { limit: 1 })

      expect(first.items.map((item) => item.episodeId)).toEqual(['ep6'])
      expect(first.nextCursor).toEqual(expect.any(String))

      prisma.$queryRaw.mockResolvedValueOnce([older])
      const second = await service.history('u1', { limit: 1, cursor: first.nextCursor! })

      expect(second.items.map((item) => item.episodeId)).toEqual(['ep2'])
      expect(second.nextCursor).toBeNull()
      const query = prisma.$queryRaw.mock.calls[1]?.[0] as { sql: string; values: unknown[] }
      expect(query.sql).toContain(`(latest."updatedAt" AT TIME ZONE 'UTC') <`)
      expect(query.sql).toContain('latest."animeId" <')
      expect(query.values).toEqual(['u1', newer.updatedAt, newer.updatedAt, 'a1', 2])
    })

    it('filters by anime title fields and ignores blank queries', async () => {
      prisma.$queryRaw.mockResolvedValue([])

      await service.history('u1', { q: ' 芙莉莲 ', limit: 20 })

      const filtered = prisma.$queryRaw.mock.calls[0]?.[0] as { sql: string; values: unknown[] }
      expect(filtered.sql).toContain('STRPOS(LOWER(a."titleCn"), LOWER(')
      expect(filtered.sql).toContain('STRPOS(LOWER(a."titleJa"), LOWER(')
      expect(filtered.sql).toContain(`STRPOS(LOWER(COALESCE(a."titleRomaji", '')), LOWER(`)
      expect(filtered.values).toEqual(['u1', '芙莉莲', '芙莉莲', '芙莉莲', 21])

      await service.history('u1', { q: '   ', limit: 20 })
      const unfiltered = prisma.$queryRaw.mock.calls[1]?.[0] as { sql: string; values: unknown[] }
      expect(unfiltered.sql).not.toContain('STRPOS')
      expect(unfiltered.values).toEqual(['u1', 21])
    })

    it('rejects a malformed cursor before querying', async () => {
      for (const cursor of [
        'not-a-cursor',
        Buffer.from('{"t":"not-a-date","a":"a1"}').toString('base64url'),
        Buffer.from('{"t":"2026-01-06T00:00:00Z","a":"../a1"}').toString('base64url'),
      ]) {
        await expect(service.history('u1', { cursor, limit: 20 })).rejects.toBeInstanceOf(
          BadRequestException,
        )
      }
      expect(prisma.$queryRaw).not.toHaveBeenCalled()
    })
  })

  describe('stats', () => {
    it('counts statuses and watched episodes (completed or at least 90%)', async () => {
      prisma.libraryEntry.groupBy.mockResolvedValue([
        { status: LibraryStatus.WATCHING, _count: { _all: 2 } },
        { status: LibraryStatus.WISH, _count: { _all: 1 } },
      ])
      prisma.watchProgress.findMany.mockResolvedValue([
        { positionSec: 1440, durationSec: 1440, completed: true },
        { positionSec: 900, durationSec: 1000, completed: false },
        { positionSec: 899, durationSec: 1000, completed: false },
        { positionSec: 10, durationSec: 1200, completed: true },
      ])

      const result = await service.stats('u1')

      expect(result.statusCounts).toEqual({ WATCHING: 2, WISH: 1, DONE: 0 })
      expect(result.episodesWatched).toBe(3)
      expect(result.minutesWatched).toBe(61)
      expect(result.hoursWatched).toBe(1)
    })
  })

  describe('setStatus and remove', () => {
    function mockLinkedAccount(accountId = 'acct-1') {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: accountId })
    }

    const savedEntry = (status: LibraryStatus) => ({
      animeId: 'a1',
      status,
      addedAt: date('2026-01-01T00:00:00Z'),
      updatedAt: date('2026-01-01T00:00:00Z'),
    })

    it('creates a new entry and emits no outbox without a linked account', async () => {
      prisma.libraryEntry.create.mockResolvedValue(savedEntry(LibraryStatus.WISH))

      const result = await service.setStatus('u1', 'a1', LibraryStatus.WISH)

      expect(result).toMatchObject({ animeId: 'a1', status: LibraryStatus.WISH })
      expect(prisma.anime.findUnique).toHaveBeenCalledWith({
        where: { id: 'a1' },
        select: { id: true },
      })
      expect(prisma.libraryEntry.create).toHaveBeenCalledWith({
        data: { userId: 'u1', animeId: 'a1', status: LibraryStatus.WISH },
      })
      expect(prisma.libraryEntry.findUnique).toHaveBeenCalledWith({
        where: { userId_animeId: { userId: 'u1', animeId: 'a1' } },
      })
      expect(prisma.bangumiSyncOutbox.create).not.toHaveBeenCalled()
      expect(prisma.watchProgress.findMany).not.toHaveBeenCalled()
    })

    it('backfills completed episodes after the collection event for a new entry', async () => {
      mockLinkedAccount()
      prisma.libraryEntry.create.mockResolvedValue(savedEntry(LibraryStatus.WATCHING))
      prisma.watchProgress.findMany.mockResolvedValue([
        { episodeId: 'ep1', positionSec: 10, durationSec: 1000, completed: true },
        { episodeId: 'ep2', positionSec: 900, durationSec: 1000, completed: false },
        { episodeId: 'ep3', positionSec: 899, durationSec: 1000, completed: false },
      ])

      await service.setStatus('u1', 'a1', LibraryStatus.WATCHING)

      expect(prisma.watchProgress.findMany).toHaveBeenCalledWith({
        where: { userId: 'u1', episode: { animeId: 'a1' } },
        select: {
          episodeId: true,
          positionSec: true,
          durationSec: true,
          completed: true,
        },
        orderBy: { episode: { number: 'asc' } },
      })
      expect(prisma.bangumiSyncOutbox.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          accountId: 'acct-1',
          kind: BangumiOutboxKind.COLLECTION_STATUS,
          animeId: 'a1',
          status: LibraryStatus.WATCHING,
        }),
        select: { seq: true },
      })
      expect(prisma.bangumiSyncOutbox.createMany).toHaveBeenCalledTimes(2)
      expect(prisma.bangumiSyncOutbox.createMany).toHaveBeenNthCalledWith(1, {
        data: [
          expect.objectContaining({
            accountId: 'acct-1',
            kind: BangumiOutboxKind.EPISODE_WATCHED,
            animeId: 'a1',
            episodeId: 'ep1',
          }),
        ],
        skipDuplicates: true,
      })
      expect(prisma.bangumiSyncOutbox.createMany).toHaveBeenNthCalledWith(2, {
        data: [
          expect.objectContaining({
            accountId: 'acct-1',
            kind: BangumiOutboxKind.EPISODE_WATCHED,
            animeId: 'a1',
            episodeId: 'ep2',
          }),
        ],
        skipDuplicates: true,
      })
      expect(prisma.bangumiSyncOutbox.create.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.bangumiSyncOutbox.createMany.mock.invocationCallOrder[0] ?? 0,
      )
    })

    it('emits only COLLECTION_STATUS when an existing entry status changes', async () => {
      mockLinkedAccount()
      const existing = savedEntry(LibraryStatus.WISH)
      prisma.libraryEntry.findUnique.mockResolvedValue(existing)
      prisma.libraryEntry.update.mockResolvedValue({ ...existing, status: LibraryStatus.DONE })

      const result = await service.setStatus('u1', 'a1', LibraryStatus.DONE)

      expect(result.status).toBe(LibraryStatus.DONE)
      expect(prisma.libraryEntry.update).toHaveBeenCalledWith({
        where: { userId_animeId: { userId: 'u1', animeId: 'a1' } },
        data: { status: LibraryStatus.DONE },
      })
      expect(prisma.bangumiSyncOutbox.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kind: BangumiOutboxKind.COLLECTION_STATUS,
          status: LibraryStatus.DONE,
        }),
        select: { seq: true },
      })
      expect(prisma.watchProgress.findMany).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.createMany).not.toHaveBeenCalled()
    })

    it('is a no-op when the requested status is unchanged', async () => {
      const existing = savedEntry(LibraryStatus.WISH)
      prisma.libraryEntry.findUnique.mockResolvedValue(existing)

      const result = await service.setStatus('u1', 'a1', LibraryStatus.WISH)

      expect(result).toEqual(existing)
      expect(prisma.libraryEntry.update).not.toHaveBeenCalled()
      expect(prisma.libraryEntry.create).not.toHaveBeenCalled()
      expect(prisma.bangumiAccount.findUnique).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.create).not.toHaveBeenCalled()
    })

    it('rejects a missing anime', async () => {
      prisma.anime.findUnique.mockResolvedValue(null)

      await expect(service.setStatus('u1', 'missing', LibraryStatus.DONE)).rejects.toBeInstanceOf(
        NotFoundException,
      )
      expect(prisma.libraryEntry.create).not.toHaveBeenCalled()
      expect(prisma.libraryEntry.update).not.toHaveBeenCalled()
    })

    it('deletes and cancels only PENDING outbox rows for the linked account', async () => {
      mockLinkedAccount()
      prisma.libraryEntry.deleteMany.mockResolvedValueOnce({ count: 1 })
      prisma.bangumiSyncOutbox.updateMany.mockResolvedValueOnce({ count: 2 })

      await expect(service.remove('u1', 'a1')).resolves.toEqual({ deleted: true })

      expect(prisma.libraryEntry.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'u1', animeId: 'a1' },
      })
      expect(prisma.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith({
        where: {
          accountId: 'acct-1',
          animeId: 'a1',
          state: BangumiOutboxState.PENDING,
        },
        data: { state: BangumiOutboxState.CANCELLED },
      })
    })

    it('deletes idempotently without outbox work when no account is linked', async () => {
      prisma.libraryEntry.deleteMany.mockResolvedValueOnce({ count: 1 })
      await expect(service.remove('u1', 'a1')).resolves.toEqual({ deleted: true })

      prisma.libraryEntry.deleteMany.mockResolvedValueOnce({ count: 0 })
      await expect(service.remove('u1', 'a1')).resolves.toEqual({ deleted: false })
      expect(prisma.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
    })
  })

  describe('Bangumi best-effort enqueue after commit', () => {
    function createJobs() {
      return {
        enqueueBangumiSync: vi.fn(async (_seq: number): Promise<void> => undefined),
      }
    }

    function serviceWithJobs(jobs: ReturnType<typeof createJobs>): LibraryService {
      return new LibraryService(prisma as unknown as PrismaService, jobs as unknown as JobsPort)
    }

    function mockLinkedAccount(accountId = 'acct-1') {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: accountId })
    }

    it('enqueues setStatus collection and backfill seqs in order after commit', async () => {
      const jobs = createJobs()
      const local = serviceWithJobs(jobs)
      mockLinkedAccount()
      prisma.libraryEntry.findUnique.mockResolvedValue(null)
      prisma.libraryEntry.create.mockResolvedValue({
        animeId: 'a1',
        status: LibraryStatus.WATCHING,
        addedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })
      prisma.watchProgress.findMany.mockResolvedValue([
        { episodeId: 'ep1', positionSec: 1440, durationSec: 1440, completed: true },
        { episodeId: 'ep2', positionSec: 900, durationSec: 1000, completed: false },
      ])
      prisma.bangumiSyncOutbox.create.mockResolvedValue({ seq: 15 })
      prisma.bangumiSyncOutbox.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ seq: 12 })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ seq: 18 })

      await local.setStatus('u1', 'a1', LibraryStatus.WATCHING)

      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[12], [15], [18]])
    })

    it('enqueues progress promotion and completion seqs and skips unchanged progress', async () => {
      const jobs = createJobs()
      const local = serviceWithJobs(jobs)
      let stored = {
        episodeId: 'ep1',
        positionSec: 100,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      }
      prisma.watchProgress.findUnique.mockImplementation(async () => ({
        completed: stored.completed,
      }))
      prisma.watchProgress.updateMany.mockImplementation(async (args: unknown) => {
        const { where, data } = args as {
          where: { clientUpdatedAt?: { lt?: Date } }
          data: Partial<typeof stored>
        }
        const incoming = where.clientUpdatedAt?.lt
        if (!(incoming instanceof Date) || stored.clientUpdatedAt.getTime() >= incoming.getTime()) {
          return { count: 0 }
        }
        stored = { ...stored, ...data }
        return { count: 1 }
      })
      prisma.watchProgress.findUniqueOrThrow.mockImplementation(async () => ({
        episodeId: stored.episodeId,
        positionSec: stored.positionSec,
        durationSec: stored.durationSec,
        completed: stored.completed,
        updatedAt: stored.updatedAt,
      }))
      mockLinkedAccount()
      prisma.libraryEntry.findUnique.mockResolvedValue({ status: LibraryStatus.WISH })
      prisma.libraryEntry.updateMany.mockResolvedValue({ count: 1 })
      prisma.bangumiSyncOutbox.create.mockResolvedValue({ seq: 20 })
      prisma.bangumiSyncOutbox.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ seq: 21 })

      await local.updateProgress('u1', 'ep1', {
        positionSec: 1440,
        durationSec: 1440,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
      })

      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[20], [21]])

      jobs.enqueueBangumiSync.mockClear()
      await local.updateProgress('u1', 'ep1', {
        positionSec: 1440,
        durationSec: 1440,
        completed: true,
        clientUpdatedAt: date('2026-01-01T00:00:00Z'),
      })
      expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('still returns successful API results when enqueue fails or rejects', async () => {
      const jobs = createJobs()
      jobs.enqueueBangumiSync
        .mockRejectedValueOnce(new Error('redis down'))
        .mockImplementationOnce(() => {
          throw new Error('redis down synchronously')
        })
      const local = serviceWithJobs(jobs)
      mockLinkedAccount()
      prisma.libraryEntry.findUnique.mockResolvedValue(null)
      prisma.libraryEntry.create.mockResolvedValue({
        animeId: 'a1',
        status: LibraryStatus.WISH,
        addedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })
      prisma.watchProgress.findMany.mockResolvedValue([
        { episodeId: 'ep1', positionSec: 900, durationSec: 1000, completed: false },
      ])
      prisma.bangumiSyncOutbox.create.mockResolvedValue({ seq: 31 })
      prisma.bangumiSyncOutbox.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ seq: 32 })

      await expect(local.setStatus('u1', 'a1', LibraryStatus.WISH)).resolves.toMatchObject({
        status: LibraryStatus.WISH,
      })
      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[31], [32]])
    })

    it('does not enqueue when the transaction fails', async () => {
      const jobs = createJobs()
      const local = serviceWithJobs(jobs)
      mockLinkedAccount()
      prisma.libraryEntry.findUnique.mockResolvedValue(null)
      prisma.libraryEntry.create.mockResolvedValue({
        animeId: 'a1',
        status: LibraryStatus.WISH,
        addedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })
      prisma.$transaction.mockRejectedValueOnce(new Error('write failed'))

      await expect(local.setStatus('u1', 'a1', LibraryStatus.WISH)).rejects.toThrow('write failed')
      expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('does not enqueue remove cancellations', async () => {
      const jobs = createJobs()
      const local = serviceWithJobs(jobs)
      mockLinkedAccount()
      prisma.libraryEntry.deleteMany.mockResolvedValueOnce({ count: 1 })
      prisma.bangumiSyncOutbox.updateMany.mockResolvedValueOnce({ count: 1 })

      await expect(local.remove('u1', 'a1')).resolves.toEqual({ deleted: true })
      expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })
  })
})

describe('library validation', () => {
  it('normalizes status casing and rejects unknown statuses', () => {
    expect(upsertLibraryEntrySchema.parse({ status: 'watching' })).toEqual({
      status: LibraryStatus.WATCHING,
    })
    expect(upsertLibraryEntrySchema.safeParse({ status: 'dropped' }).success).toBe(false)
    expect(libraryListQuerySchema.parse({ status: '' })).toEqual({})
    expect(libraryListQuerySchema.parse({ status: 'done' })).toEqual({
      status: LibraryStatus.DONE,
    })
  })

  it('normalizes progress history queries and validates cursor bounds', () => {
    expect(progressHistoryQuerySchema.parse({})).toEqual({ limit: 20 })
    expect(progressHistoryQuerySchema.parse({ q: '  芙莉莲  ', cursor: '', limit: '5' })).toEqual({
      q: '芙莉莲',
      limit: 5,
    })
    expect(progressHistoryQuerySchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(progressHistoryQuerySchema.safeParse({ limit: 51 }).success).toBe(false)
    expect(progressHistoryQuerySchema.safeParse({ q: 'x'.repeat(101) }).success).toBe(false)
    expect(progressHistoryQuerySchema.safeParse({ cursor: 'x'.repeat(513) }).success).toBe(false)
  })

  it('requires a positive duration but allows out-of-range positions for clamping', () => {
    expect(updateProgressSchema.safeParse({ positionSec: -5, durationSec: 60 }).success).toBe(true)
    expect(updateProgressSchema.safeParse({ positionSec: 0, durationSec: 0 }).success).toBe(false)
  })

  it('accepts an optional client timestamp and rejects invalid values', () => {
    const parsed = updateProgressSchema.parse({
      positionSec: 10,
      durationSec: 60,
      clientUpdatedAt: '2026-01-02T03:04:05.000Z',
    })
    expect(parsed.clientUpdatedAt).toEqual(new Date('2026-01-02T03:04:05.000Z'))
    expect(
      updateProgressSchema.safeParse({
        positionSec: 10,
        durationSec: 60,
        clientUpdatedAt: 'not-a-date',
      }).success,
    ).toBe(false)
    expect(
      updateProgressSchema.safeParse({
        positionSec: 10,
        durationSec: 60,
        clientUpdatedAt: null,
      }).success,
    ).toBe(false)
  })
})
