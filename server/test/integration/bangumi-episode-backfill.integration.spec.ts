import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BangumiClient, BangumiEpisode } from '../../src/bangumi/bangumi.client'
import { backfillBangumiEpisodes } from '../../src/catalog/episode-backfill'
import type { PrismaService } from '../../src/prisma/prisma.service'
import { createAnime, createEpisode, createPrisma, resetDatabase } from './helpers'

let prisma: PrismaService

function fakeClient(episodesBySubject: Record<number, BangumiEpisode[]>) {
  return {
    getEpisodes: vi.fn(async (subjectId: number) => episodesBySubject[subjectId] ?? []),
  } as unknown as Pick<BangumiClient, 'getEpisodes'>
}

beforeAll(async () => {
  prisma = await createPrisma()
})

beforeEach(async () => {
  await resetDatabase(prisma)
})

afterAll(async () => {
  await prisma?.$disconnect()
})

describe('Bangumi episode backfill persistence', () => {
  it('updates, replaces, preserves equal ids, skips non-catalog anime, and is idempotent', async () => {
    const anime = await createAnime(prisma, { bangumiId: 400602, slug: 'alpha' })
    const ep1 = await createEpisode(prisma, { animeId: anime.id, number: 1 })
    const ep2 = await createEpisode(prisma, {
      animeId: anime.id,
      number: 2,
      bangumiEpisodeId: 1002,
    })
    const ep3 = await createEpisode(prisma, {
      animeId: anime.id,
      number: 3,
      bangumiEpisodeId: 999,
    })
    const ep4 = await createEpisode(prisma, { animeId: anime.id, number: 4 })
    await createAnime(prisma, { bangumiId: null, slug: 'legacy' })
    await createAnime(prisma, { bangumiId: 400603, slug: 'empty' })
    const client = fakeClient({
      400602: [
        { id: 1001, ep: 1 },
        { id: 1002, ep: 2 },
        { id: 1003, ep: 3 },
        { id: 1004, ep: 4 },
        { id: 1005, type: 1, ep: 5 },
      ],
    })

    const first = await backfillBangumiEpisodes({ prisma, client })

    expect(first.failures).toEqual([])
    expect(first.summary).toEqual({
      processed: 1,
      updated: 2,
      replaced: 1,
      alreadyMapped: 1,
      unmatched: 0,
      failedAnime: 0,
      skippedNoBangumiId: 1,
      skippedNoLocalEpisodes: 1,
    })
    const ids = await prisma.episode.findMany({
      where: { animeId: anime.id },
      orderBy: { number: 'asc' },
      select: { id: true, bangumiEpisodeId: true },
    })
    expect(ids).toEqual([
      { id: ep1.id, bangumiEpisodeId: 1001 },
      { id: ep2.id, bangumiEpisodeId: 1002 },
      { id: ep3.id, bangumiEpisodeId: 1003 },
      { id: ep4.id, bangumiEpisodeId: 1004 },
    ])

    const second = await backfillBangumiEpisodes({ prisma, client })
    expect(second.summary).toMatchObject({
      processed: 1,
      updated: 0,
      replaced: 0,
      alreadyMapped: 4,
      failedAnime: 0,
    })
  })

  it('leaves the database unchanged in dry-run mode', async () => {
    const anime = await createAnime(prisma, { bangumiId: 400602, slug: 'alpha' })
    const episode = await createEpisode(prisma, { animeId: anime.id, number: 1 })
    const client = fakeClient({ 400602: [{ id: 1001, ep: 1 }] })

    const result = await backfillBangumiEpisodes({ prisma, client }, { dryRun: true })

    expect(result.summary).toMatchObject({ processed: 1, updated: 1, failedAnime: 0 })
    await expect(
      prisma.episode.findUniqueOrThrow({ where: { id: episode.id } }),
    ).resolves.toMatchObject({ bangumiEpisodeId: null })
  })

  it('rolls back one anime on a unique constraint collision and continues others', async () => {
    const firstAnime = await createAnime(prisma, { bangumiId: 400602, slug: 'alpha' })
    const firstEpisode = await createEpisode(prisma, { animeId: firstAnime.id, number: 1 })
    const secondAnime = await createAnime(prisma, { bangumiId: 400603, slug: 'beta' })
    const secondEpisode = await createEpisode(prisma, { animeId: secondAnime.id, number: 1 })
    const client = fakeClient({
      400602: [{ id: 5001, ep: 1 }],
      400603: [{ id: 5001, ep: 1 }],
    })

    const result = await backfillBangumiEpisodes({ prisma, client })

    expect(result.summary).toMatchObject({ processed: 2, failedAnime: 1, updated: 1 })
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({ bangumiId: 400603 })
    const rows = await prisma.episode.findMany({
      select: { id: true, bangumiEpisodeId: true },
    })
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: firstEpisode.id, bangumiEpisodeId: 5001 },
        { id: secondEpisode.id, bangumiEpisodeId: null },
      ]),
    )
  })
})
