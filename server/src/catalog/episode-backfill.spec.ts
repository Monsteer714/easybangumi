import { describe, expect, it, vi } from 'vitest'
import type { BangumiClient, BangumiEpisode } from '../bangumi/bangumi.client'
import type { PrismaService } from '../prisma/prisma.service'
import {
  backfillBangumiEpisodes,
  parseEpisodeBackfillArgs,
  type EpisodeBackfillSummary,
} from './episode-backfill'

interface BackfillAnimeRow {
  id: string
  slug: string
  bangumiId: number | null
  episodes: Array<{ id: string; number: number; bangumiEpisodeId: number | null }>
}

function summary(overrides: Partial<EpisodeBackfillSummary> = {}): EpisodeBackfillSummary {
  return {
    processed: 0,
    updated: 0,
    replaced: 0,
    alreadyMapped: 0,
    unmatched: 0,
    failedAnime: 0,
    skippedNoBangumiId: 0,
    skippedNoLocalEpisodes: 0,
    ...overrides,
  }
}

function createHarness(
  animeRows: BackfillAnimeRow[],
  options: {
    skippedNoBangumiId?: number
    skippedNoLocalEpisodes?: number
    getEpisodes?: (bangumiId: number) => Promise<BangumiEpisode[]>
    transaction?: (
      fn: (tx: unknown) => Promise<unknown>,
      tx: { episode: { update: ReturnType<typeof vi.fn> } },
    ) => Promise<unknown>
  } = {},
) {
  const update = vi.fn(async (_args: unknown) => ({}))
  const tx = { episode: { update } }
  const count = vi.fn(async (args: { where: { bangumiId: unknown } }) => {
    if (args.where.bangumiId === null) return options.skippedNoBangumiId ?? 0
    return options.skippedNoLocalEpisodes ?? 0
  })
  const findMany = vi.fn(async (_args: unknown) => animeRows)
  const transaction = vi.fn(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      await (options.transaction ? options.transaction(fn, tx) : fn(tx)),
  )
  const prisma = {
    anime: { count, findMany },
    $transaction: transaction,
  }
  const getEpisodes = vi.fn(
    options.getEpisodes ?? (async (_bangumiId: number): Promise<BangumiEpisode[]> => []),
  )
  const client = { getEpisodes }
  return {
    deps: {
      prisma: prisma as unknown as PrismaService,
      client: client as unknown as Pick<BangumiClient, 'getEpisodes'>,
    },
    prisma,
    update,
    count,
    findMany,
    transaction,
    getEpisodes,
  }
}

const rowAlpha: BackfillAnimeRow = {
  id: 'a1',
  slug: 'alpha',
  bangumiId: 10,
  episodes: [
    { id: 'e1', number: 1, bangumiEpisodeId: null },
    { id: 'e2', number: 2, bangumiEpisodeId: 102 },
    { id: 'e3', number: 3, bangumiEpisodeId: null },
    { id: 'e4', number: 4, bangumiEpisodeId: 999 },
  ],
}

const rowBeta: BackfillAnimeRow = {
  id: 'a2',
  slug: 'beta',
  bangumiId: 20,
  episodes: [{ id: 'e5', number: 1, bangumiEpisodeId: 201 }],
}

const alphaEpisodes: BangumiEpisode[] = [
  { id: 101, type: 0, ep: 1 },
  { id: 102, ep: 2 },
  { id: 9999, type: 1, ep: 3 },
  { id: 104, ep: 4 },
  { id: 105, ep: 5 },
]

const betaEpisodes: BangumiEpisode[] = [{ id: 201, ep: 1 }]

describe('parseEpisodeBackfillArgs', () => {
  it('parses dry-run and limit flags', () => {
    expect(parseEpisodeBackfillArgs([])).toEqual({ dryRun: false })
    expect(parseEpisodeBackfillArgs(['--dry-run'])).toEqual({ dryRun: true })
    expect(parseEpisodeBackfillArgs(['--limit', '5'])).toEqual({ dryRun: false, limit: 5 })
    expect(parseEpisodeBackfillArgs(['--limit=3', '--dry-run'])).toEqual({
      dryRun: true,
      limit: 3,
    })
  })

  it.each([
    [['--limit']],
    [['--limit', '0']],
    [['--limit', '-2']],
    [['--limit', '1.5']],
    [['--limit', 'abc']],
    [['--limit=']],
    [['--unknown']],
  ])('rejects invalid arguments: %s', (args) => {
    expect(() => parseEpisodeBackfillArgs(args)).toThrow()
  })
})

describe('backfillBangumiEpisodes', () => {
  it('updates null ids, replaces differing ids, preserves equal ids, reports unmatched and skips', async () => {
    const harness = createHarness([rowAlpha, rowBeta], {
      skippedNoBangumiId: 2,
      skippedNoLocalEpisodes: 1,
      getEpisodes: async (bangumiId) => (bangumiId === 10 ? alphaEpisodes : betaEpisodes),
    })

    const result = await backfillBangumiEpisodes(harness.deps)

    expect(result).toEqual({
      summary: summary({
        processed: 2,
        updated: 1,
        replaced: 1,
        alreadyMapped: 2,
        unmatched: 1,
        skippedNoBangumiId: 2,
        skippedNoLocalEpisodes: 1,
      }),
      failures: [],
    })
    expect(harness.findMany).toHaveBeenCalledWith({
      where: { bangumiId: { not: null }, episodes: { some: {} } },
      orderBy: { slug: 'asc' },
      select: {
        id: true,
        slug: true,
        bangumiId: true,
        episodes: {
          select: { id: true, number: true, bangumiEpisodeId: true },
          orderBy: { number: 'asc' },
        },
      },
    })
    expect(harness.transaction).toHaveBeenCalledTimes(1)
    expect(harness.update).toHaveBeenCalledTimes(2)
    expect(harness.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'e1' },
      data: { bangumiEpisodeId: 101 },
    })
    expect(harness.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'e4' },
      data: { bangumiEpisodeId: 104 },
    })
  })

  it('reports dry-run counts without writing to the database', async () => {
    const harness = createHarness([rowAlpha, rowBeta], {
      getEpisodes: async (bangumiId) => (bangumiId === 10 ? alphaEpisodes : betaEpisodes),
    })

    const result = await backfillBangumiEpisodes(harness.deps, { dryRun: true })

    expect(result.summary).toEqual(
      summary({ processed: 2, updated: 1, replaced: 1, alreadyMapped: 2, unmatched: 1 }),
    )
    expect(harness.transaction).not.toHaveBeenCalled()
    expect(harness.update).not.toHaveBeenCalled()
    expect(harness.getEpisodes).toHaveBeenCalledTimes(2)
  })

  it('applies --limit and validates the limit value', async () => {
    const harness = createHarness([rowAlpha], {
      getEpisodes: async () => alphaEpisodes,
    })

    await backfillBangumiEpisodes(harness.deps, { limit: 1 })

    expect(harness.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { slug: 'asc' }, take: 1 }),
    )
    await expect(backfillBangumiEpisodes(harness.deps, { limit: 0 })).rejects.toThrow(
      'limit must be a positive integer',
    )
    await expect(backfillBangumiEpisodes(harness.deps, { limit: 1.5 })).rejects.toThrow(
      'limit must be a positive integer',
    )
  })

  it('continues after a Bangumi error in one anime and reports the failure', async () => {
    const harness = createHarness([rowAlpha, rowBeta], {
      getEpisodes: async (bangumiId) => {
        if (bangumiId === 10) throw new Error('bangumi down')
        return betaEpisodes
      },
    })

    const result = await backfillBangumiEpisodes(harness.deps)

    expect(result.summary).toMatchObject({ processed: 2, failedAnime: 1, updated: 0 })
    expect(result.failures).toEqual([{ slug: 'alpha', bangumiId: 10, message: 'bangumi down' }])
    expect(harness.update).not.toHaveBeenCalled()
  })

  it('rolls back one anime on a database error and continues with the next anime', async () => {
    const rowA: BackfillAnimeRow = {
      id: 'a1',
      slug: 'alpha',
      bangumiId: 10,
      episodes: [{ id: 'e1', number: 1, bangumiEpisodeId: null }],
    }
    const rowB: BackfillAnimeRow = {
      id: 'a2',
      slug: 'beta',
      bangumiId: 20,
      episodes: [{ id: 'e2', number: 1, bangumiEpisodeId: null }],
    }
    let attempts = 0
    const harness = createHarness([rowA, rowB], {
      getEpisodes: async (bangumiId) => [{ id: bangumiId * 10, ep: 1 }],
      transaction: async (fn, tx) => {
        attempts += 1
        if (attempts === 1) throw new Error('unique constraint conflict')
        return fn(tx)
      },
    })

    const result = await backfillBangumiEpisodes(harness.deps)

    expect(result.summary).toMatchObject({ processed: 2, failedAnime: 1, updated: 1 })
    expect(result.failures).toEqual([
      { slug: 'alpha', bangumiId: 10, message: 'unique constraint conflict' },
    ])
    expect(harness.update).toHaveBeenCalledTimes(1)
    expect(harness.update).toHaveBeenCalledWith({
      where: { id: 'e2' },
      data: { bangumiEpisodeId: 200 },
    })
  })

  it('treats invalid or missing Bangumi ids as unmatched and never clears an existing id', async () => {
    const row: BackfillAnimeRow = {
      id: 'a1',
      slug: 'alpha',
      bangumiId: 10,
      episodes: [
        { id: 'e1', number: 1, bangumiEpisodeId: null },
        { id: 'e2', number: 2, bangumiEpisodeId: 555 },
      ],
    }
    const harness = createHarness([row], {
      getEpisodes: async () => [
        { id: 0, ep: 1 },
        { id: undefined as unknown as number, ep: 2 },
      ],
    })

    const result = await backfillBangumiEpisodes(harness.deps)

    expect(result.summary).toMatchObject({ processed: 1, updated: 0, replaced: 0, unmatched: 2 })
    expect(harness.transaction).not.toHaveBeenCalled()
    expect(harness.update).not.toHaveBeenCalled()
  })

  it('does not write when every local episode is already mapped or unmatched', async () => {
    const rowWithoutBangumiId: BackfillAnimeRow = {
      id: 'legacy',
      slug: 'legacy',
      bangumiId: null,
      episodes: [{ id: 'legacy-ep', number: 1, bangumiEpisodeId: null }],
    }
    const harness = createHarness([rowBeta, rowWithoutBangumiId], {
      getEpisodes: async () => betaEpisodes,
    })
    const result = await backfillBangumiEpisodes(harness.deps)
    expect(result.summary).toMatchObject({ processed: 1, alreadyMapped: 1 })
    expect(harness.getEpisodes).toHaveBeenCalledTimes(1)
    expect(harness.transaction).not.toHaveBeenCalled()
  })
})
