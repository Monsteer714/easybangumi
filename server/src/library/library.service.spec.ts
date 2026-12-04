import { NotFoundException } from '@nestjs/common'
import { LibraryStatus } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import {
  libraryListQuerySchema,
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

const episode = (id: string, animeId: string, overrides: Partial<EpisodeSummary> = {}): EpisodeSummary => ({
  id,
  animeId,
  number: 1,
  title: null,
  titleJa: null,
  durationSec: 1440,
  ...overrides,
})

function createPrismaMock() {
  return {
    anime: { findUnique: vi.fn() },
    episode: { findUnique: vi.fn() },
    libraryEntry: {
      findMany: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      groupBy: vi.fn(),
    },
    watchProgress: {
      createMany: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
    },
  }
}

describe('LibraryService', () => {
  let prisma: ReturnType<typeof createPrismaMock>
  let service: LibraryService

  beforeEach(() => {
    prisma = createPrismaMock()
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

    beforeEach(() => {
      prisma.episode.findUnique.mockResolvedValue({ id: 'ep1', animeId: 'a1' })
      prisma.libraryEntry.upsert.mockResolvedValue({})
    })

    it('clamps position into the episode duration and auto-completes past 95%', async () => {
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

    it('auto-creates a WATCHING library entry without changing an existing status', async () => {
      mockProgressStore()

      await service.updateProgress('u1', 'ep1', { positionSec: 100, durationSec: 1000 })

      expect(prisma.libraryEntry.upsert).toHaveBeenCalledWith({
        where: { userId_animeId: { userId: 'u1', animeId: 'a1' } },
        create: { userId: 'u1', animeId: 'a1', status: LibraryStatus.WATCHING },
        update: {},
      })
    })

    it('completes explicitly or at exactly 95%', async () => {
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
        positionSec: 950,
        durationSec: 1000,
        clientUpdatedAt: date('2026-01-01T00:00:01Z'),
      })
      expect(prisma.watchProgress.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ completed: true }),
        }),
      )

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 940,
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

    it('rejects unknown episodes', async () => {
      prisma.episode.findUnique.mockResolvedValue(null)

      await expect(
        service.updateProgress('u1', 'missing', { positionSec: 0, durationSec: 100 }),
      ).rejects.toBeInstanceOf(NotFoundException)
      expect(prisma.watchProgress.createMany).not.toHaveBeenCalled()
      expect(prisma.watchProgress.updateMany).not.toHaveBeenCalled()
      expect(prisma.libraryEntry.upsert).not.toHaveBeenCalled()
    })

    it('does not let an older client write overwrite newer progress', async () => {
      const store = mockProgressStore({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
        updatedAt: date('2026-01-02T00:00:00Z'),
      })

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
      expect(store.stored).toEqual({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: date('2026-01-02T00:00:00Z'),
        updatedAt: date('2026-01-02T00:00:00Z'),
      })
      expect(prisma.libraryEntry.upsert).not.toHaveBeenCalled()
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
      expect(prisma.libraryEntry.upsert).toHaveBeenCalled()
    })

    it('treats an equal client timestamp as an idempotent repeated write', async () => {
      const timestamp = date('2026-01-02T00:00:00Z')
      const store = mockProgressStore({
        episodeId: 'ep1',
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: timestamp,
        updatedAt: date('2026-01-02T00:00:00Z'),
      })

      const saved = await service.updateProgress('u1', 'ep1', {
        positionSec: 600,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: timestamp,
      })

      expect(saved.updatedAt).toEqual(date('2026-01-02T00:00:00Z'))
      expect(store.stored?.updatedAt).toEqual(date('2026-01-02T00:00:00Z'))
      expect(prisma.libraryEntry.upsert).not.toHaveBeenCalled()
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

    it('excludes an anime whose latest progress is at or above 95%', async () => {
      prisma.libraryEntry.findMany.mockResolvedValue([{ animeId: 'a1' }])
      prisma.watchProgress.findMany.mockResolvedValue([
        {
          episodeId: 'ep1',
          positionSec: 950,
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

  describe('stats', () => {
    it('counts statuses and watched episodes (completed or at least 95%)', async () => {
      prisma.libraryEntry.groupBy.mockResolvedValue([
        { status: LibraryStatus.WATCHING, _count: { _all: 2 } },
        { status: LibraryStatus.WISH, _count: { _all: 1 } },
      ])
      prisma.watchProgress.findMany.mockResolvedValue([
        { positionSec: 1440, durationSec: 1440, completed: true },
        { positionSec: 950, durationSec: 1000, completed: false },
        { positionSec: 940, durationSec: 1000, completed: false },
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
    it('validates the anime before upserting the library entry', async () => {
      prisma.anime.findUnique.mockResolvedValue({ id: 'a1' })
      prisma.libraryEntry.upsert.mockResolvedValue({
        animeId: 'a1',
        status: LibraryStatus.WISH,
        addedAt: date('2026-01-01T00:00:00Z'),
        updatedAt: date('2026-01-01T00:00:00Z'),
      })

      const result = await service.setStatus('u1', 'a1', LibraryStatus.WISH)

      expect(result).toMatchObject({ animeId: 'a1', status: LibraryStatus.WISH })
      expect(prisma.libraryEntry.upsert).toHaveBeenCalledWith({
        where: { userId_animeId: { userId: 'u1', animeId: 'a1' } },
        create: { userId: 'u1', animeId: 'a1', status: LibraryStatus.WISH },
        update: { status: LibraryStatus.WISH },
      })
    })

    it('rejects a missing anime', async () => {
      prisma.anime.findUnique.mockResolvedValue(null)

      await expect(service.setStatus('u1', 'missing', LibraryStatus.DONE)).rejects.toBeInstanceOf(
        NotFoundException,
      )
      expect(prisma.libraryEntry.upsert).not.toHaveBeenCalled()
    })

    it('deletes idempotently', async () => {
      prisma.libraryEntry.deleteMany.mockResolvedValueOnce({ count: 1 })
      await expect(service.remove('u1', 'a1')).resolves.toEqual({ deleted: true })

      prisma.libraryEntry.deleteMany.mockResolvedValueOnce({ count: 0 })
      await expect(service.remove('u1', 'a1')).resolves.toEqual({ deleted: false })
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

  it('requires a positive duration but allows out-of-range positions for clamping', () => {
    expect(
      updateProgressSchema.safeParse({ positionSec: -5, durationSec: 60 }).success,
    ).toBe(true)
    expect(
      updateProgressSchema.safeParse({ positionSec: 0, durationSec: 0 }).success,
    ).toBe(false)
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
