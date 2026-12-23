import { describe, expect, it, vi } from 'vitest'
import { applyEpisodeOffset } from '../acquisitions/release/episode'
import type { BangumiClient } from '../bangumi/bangumi.client'
import { CatalogImportService } from './catalog-import.service'
import type { BangumiService } from './bangumi.service'
import type { PrismaService } from '../prisma/prisma.service'

const ANIME = {
  id: 'anime-1',
  slug: 'bgm-400602',
  titleCn: '葬送的芙莉莲',
  titleJa: '葬送のフリーレン',
  titleRomaji: "Frieren: Beyond Journey's End",
  year: 2023,
  status: 'FINISHED' as const,
  totalEpisodes: 28,
  coverPath: '/media/covers/bgm-400602.jpg',
}

function makeService(
  options: {
    alias?: unknown
    aliases?: unknown[]
    local?: unknown[]
    search?: unknown[]
    subject?: unknown
    existingAnime?: unknown
    episode?: unknown
    anime?: unknown
  } = {},
) {
  const animeUpdates: unknown[] = []
  const prisma = {
    animeAlias: {
      findMany: vi.fn(async () => options.aliases ?? (options.alias ? [options.alias] : [])),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    anime: {
      findUnique: vi
        .fn()
        .mockResolvedValueOnce(options.existingAnime ?? null)
        .mockResolvedValueOnce(options.anime ?? ANIME),
      findMany: vi.fn(async () => options.local ?? []),
      update: vi.fn(async () => ({})),
    },
    episode: {
      findUnique: vi.fn(async () => options.episode ?? null),
      create: vi.fn(async () => ({ id: 'episode-2', number: 2, provisional: true })),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) =>
      callback({
        episode: {
          create: vi.fn(async (args: { data: { number: number } }) => ({
            id: 'episode-2',
            number: args.data.number,
            provisional: true,
          })),
        },
        anime: {
          update: vi.fn(async (args: unknown) => {
            animeUpdates.push(args)
            return {}
          }),
        },
      }),
    ),
  }
  const bangumi = {
    syncSubject: vi.fn(async () => ({
      animeId: 'anime-1',
      slug: 'bgm-400602',
      episodeCount: 28,
      coverDownloaded: true,
    })),
  }
  const client = {
    searchSubjects: vi.fn(async () => options.search ?? []),
    getSubject: vi.fn(async () => options.subject ?? null),
  }
  return {
    service: new CatalogImportService(
      prisma as unknown as PrismaService,
      bangumi as unknown as BangumiService,
      client as unknown as BangumiClient,
    ),
    prisma,
    bangumi,
    client,
    animeUpdates,
  }
}

describe('CatalogImportService', () => {
  it('imports a Bangumi subject and adds title aliases', async () => {
    const { service, prisma, bangumi } = makeService()

    const result = await service.importByBangumiId(400602)

    expect(result.created).toBe(true)
    expect(result.anime.id).toBe('anime-1')
    expect(result.episodeCount).toBe(28)
    expect(bangumi.syncSubject).toHaveBeenCalledWith(400602)
    expect(prisma.animeAlias.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ animeId: 'anime-1', source: 'BANGUMI' }),
        ]),
      }),
    )
  })

  it('resolves an exact alias without calling Bangumi search', async () => {
    const { service, prisma, client } = makeService({
      alias: {
        animeId: 'anime-1',
        anime: {
          id: 'anime-1',
          slug: 'frieren',
          titleCn: '葬送的芙莉莲',
          titleJa: '葬送のフリーレン',
          titleRomaji: "Frieren: Beyond Journey's End",
        },
      },
    })

    const result = await service.resolveByTitle('葬送的芙莉莲', { allowImport: true })

    expect(result).toMatchObject({
      animeId: 'anime-1',
      confidence: 1,
      source: 'alias',
    })
    expect(client.searchSubjects).not.toHaveBeenCalled()
    expect(prisma.anime.findMany).not.toHaveBeenCalled()
  })

  it('does not match a season-one alias for a season-two release', async () => {
    const { service } = makeService({
      alias: {
        animeId: 'anime-1',
        anime: {
          id: 'anime-1',
          slug: 'frieren',
          titleCn: '葬送的芙莉莲',
          titleJa: '葬送のフリーレン',
          titleRomaji: "Frieren: Beyond Journey's End",
        },
      },
    })

    const result = await service.resolveByTitle('葬送的芙莉莲', {
      allowImport: false,
      season: 2,
    })

    expect(result).toBeNull()
  })

  it('matches a local title whose season uses Chinese numerals', async () => {
    const { service } = makeService({
      local: [
        {
          id: 'anime-kusuriya-s3',
          slug: 'kusuriya-s3',
          titleCn: '药屋少女的呢喃 第三季',
          titleJa: '薬屋のひとりごと',
          titleRomaji: 'Kusuriya no Hitorigoto',
          year: 2026,
          episodeOffset: 0,
          totalEpisodes: 12,
        },
      ],
    })

    const result = await service.resolveByTitle('Kusuriya no Hitorigoto', {
      allowImport: false,
      season: 3,
      episode: 12,
    })

    expect(result).toMatchObject({
      animeId: 'anime-kusuriya-s3',
      source: 'local',
      confidence: 1,
    })
  })

  it('matches an alias whose title carries the requested season', async () => {
    const { service } = makeService({
      alias: {
        animeId: 'anime-2',
        anime: {
          id: 'anime-2',
          slug: 'frieren-s2',
          titleCn: '葬送的芙莉莲 第二季',
          titleJa: '葬送のフリーレン 第2期',
          titleRomaji: "Frieren: Beyond Journey's End Season 2",
        },
      },
    })

    const result = await service.resolveByTitle('葬送的芙莉莲', {
      allowImport: false,
      season: 2,
    })

    expect(result).toMatchObject({ animeId: 'anime-2', source: 'alias' })
  })

  it('prefers the sequel alias whose episode offset makes the absolute episode fit', async () => {
    const { service, client } = makeService({
      aliases: [
        {
          animeId: 'anime-s1',
          anime: {
            id: 'anime-s1',
            slug: 'koori-s1',
            titleCn: '冰之城墙',
            titleJa: '氷の城壁',
            titleRomaji: 'Koori no Jouheki',
            episodeOffset: 0,
            totalEpisodes: 14,
          },
        },
        {
          animeId: 'anime-s2',
          anime: {
            id: 'anime-s2',
            slug: 'koori-s2',
            titleCn: '冰之城墙 第二季',
            titleJa: '氷の城壁 第2期',
            titleRomaji: 'Koori no Jouheki 2nd Season',
            episodeOffset: -14,
            totalEpisodes: 13,
          },
        },
      ],
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: true,
      episode: 24,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s2',
      source: 'alias',
      episodeOffset: -14,
      totalEpisodes: 13,
    })
    expect(applyEpisodeOffset(24, result?.episodeOffset ?? 0)).toBe(10)
    expect(result?.episodeMismatch).toBeUndefined()
    expect(client.searchSubjects).not.toHaveBeenCalled()
  })

  it('prefers the earliest season alias when an unmarked episode fits both', async () => {
    const { service, client } = makeService({
      aliases: [
        {
          animeId: 'anime-s2',
          anime: {
            id: 'anime-s2',
            slug: 'koori-s2',
            titleCn: '冰之城墙 第二季',
            titleJa: '氷の城壁 第2期',
            titleRomaji: 'Koori no Jouheki 2nd Season',
            episodeOffset: -14,
            totalEpisodes: 13,
          },
        },
        {
          animeId: 'anime-s1',
          anime: {
            id: 'anime-s1',
            slug: 'koori-s1',
            titleCn: '冰之城墙',
            titleJa: '氷の城壁',
            titleRomaji: 'Koori no Jouheki',
            episodeOffset: 0,
            totalEpisodes: 14,
          },
        },
      ],
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: false,
      episode: 1,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s1',
      source: 'alias',
      episodeOffset: 0,
      totalEpisodes: 14,
    })
    expect(result?.episodeMismatch).toBeUndefined()
    expect(client.searchSubjects).not.toHaveBeenCalled()
  })

  it('filters aliases to the requested season for a season-marked episode', async () => {
    const { service } = makeService({
      aliases: [
        {
          animeId: 'anime-s1',
          anime: {
            id: 'anime-s1',
            slug: 'koori-s1',
            titleCn: '冰之城墙',
            titleJa: '氷の城壁',
            titleRomaji: 'Koori no Jouheki',
            episodeOffset: 0,
            totalEpisodes: 14,
          },
        },
        {
          animeId: 'anime-s2',
          anime: {
            id: 'anime-s2',
            slug: 'koori-s2',
            titleCn: '冰之城墙 第二季',
            titleJa: '氷の城壁 第2期',
            titleRomaji: 'Koori no Jouheki 2nd Season',
            episodeOffset: -14,
            totalEpisodes: 13,
          },
        },
      ],
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: false,
      season: 2,
      episode: 1,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s2',
      source: 'alias',
      episodeOffset: -14,
    })
    expect(result?.episodeMismatch).toBeUndefined()
  })

  it('prefers the earliest local season when an unmarked episode fits both', async () => {
    const { service } = makeService({
      local: [
        {
          id: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          titleJa: '氷の城壁 第2期',
          titleRomaji: 'Koori no Jouheki 2nd Season',
          year: 2026,
          episodeOffset: -14,
          totalEpisodes: 13,
        },
        {
          id: 'anime-s1',
          slug: 'koori-s1',
          titleCn: '冰之城墙',
          titleJa: '氷の城壁',
          titleRomaji: 'Koori no Jouheki',
          year: 2020,
          episodeOffset: 0,
          totalEpisodes: 14,
        },
      ],
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: false,
      year: 2026,
      episode: 1,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s1',
      source: 'local',
      episodeOffset: 0,
    })
    expect(result?.episodeMismatch).toBeUndefined()
  })

  it('keeps the sequel local match when only its offset fits the episode', async () => {
    const { service } = makeService({
      local: [
        {
          id: 'anime-s1',
          slug: 'koori-s1',
          titleCn: '冰之城墙',
          titleJa: '氷の城壁',
          titleRomaji: 'Koori no Jouheki',
          year: 2022,
          episodeOffset: 0,
          totalEpisodes: 14,
        },
        {
          id: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          titleJa: '氷の城壁 第2期',
          titleRomaji: 'Koori no Jouheki 2nd Season',
          year: 2026,
          episodeOffset: -14,
          totalEpisodes: 13,
        },
      ],
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: false,
      episode: 24,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s2',
      source: 'local',
      episodeOffset: -14,
      totalEpisodes: 13,
    })
    expect(applyEpisodeOffset(24, result?.episodeOffset ?? 0)).toBe(10)
    expect(result?.episodeMismatch).toBeUndefined()
  })

  it('flags an out-of-range alias match instead of importing a duplicate', async () => {
    const { service, client } = makeService({
      alias: {
        animeId: 'anime-s2',
        anime: {
          id: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          titleJa: '氷の城壁 第2期',
          titleRomaji: 'Koori no Jouheki 2nd Season',
          episodeOffset: -14,
          totalEpisodes: 13,
        },
      },
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: true,
      episode: 40,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s2',
      source: 'alias',
      episodeMismatch: true,
    })
    expect(client.searchSubjects).not.toHaveBeenCalled()
  })

  it('does not subtract the offset from a season-marked relative episode', async () => {
    const { service } = makeService({
      alias: {
        animeId: 'anime-s2',
        anime: {
          id: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          titleJa: '氷の城壁 第2期',
          titleRomaji: 'Koori no Jouheki 2nd Season',
          episodeOffset: -14,
          totalEpisodes: 13,
        },
      },
    })

    const result = await service.resolveByTitle('冰之城墙 第二季', {
      allowImport: false,
      season: 2,
      episode: 1,
    })

    expect(result).toMatchObject({ animeId: 'anime-s2', source: 'alias' })
    expect(result?.episodeMismatch).toBeUndefined()
  })

  it('does not let the offset hide an out-of-range season-marked episode', async () => {
    const { service } = makeService({
      alias: {
        animeId: 'anime-s2',
        anime: {
          id: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          titleJa: '氷の城壁 第2期',
          titleRomaji: 'Koori no Jouheki 2nd Season',
          episodeOffset: -14,
          totalEpisodes: 13,
        },
      },
    })

    const result = await service.resolveByTitle('冰之城墙 第二季', {
      allowImport: false,
      season: 2,
      episode: 20,
    })

    expect(result).toMatchObject({
      animeId: 'anime-s2',
      episodeMismatch: true,
    })
  })

  it('uses a feed offset while selecting the season', async () => {
    const { service } = makeService({
      alias: {
        animeId: 'anime-s2',
        anime: {
          id: 'anime-s2',
          slug: 'koori-s2',
          titleCn: '冰之城墙 第二季',
          titleJa: '氷の城壁 第2期',
          titleRomaji: 'Koori no Jouheki 2nd Season',
          episodeOffset: 0,
          totalEpisodes: 13,
        },
      },
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: false,
      episode: 24,
      episodeOffset: -14,
    })

    expect(result).toMatchObject({ animeId: 'anime-s2' })
    expect(result?.episodeMismatch).toBeUndefined()
  })

  it('flags mixed known and unknown season totals instead of guessing', async () => {
    const { service } = makeService({
      aliases: [
        {
          animeId: 'anime-s1',
          anime: {
            id: 'anime-s1',
            slug: 'koori-s1',
            titleCn: '冰之城墙',
            titleJa: '氷の城壁',
            titleRomaji: 'Koori no Jouheki',
            episodeOffset: 0,
            totalEpisodes: null,
          },
        },
        {
          animeId: 'anime-s2',
          anime: {
            id: 'anime-s2',
            slug: 'koori-s2',
            titleCn: '冰之城墙 第二季',
            titleJa: '氷の城壁 第2期',
            titleRomaji: 'Koori no Jouheki 2nd Season',
            episodeOffset: 0,
            totalEpisodes: 13,
          },
        },
      ],
    })

    const result = await service.resolveByTitle('Koori no Jouheki', {
      allowImport: false,
      episode: 10,
    })

    expect(result?.episodeMismatch).toBe(true)
  })

  it('does not flip a finished anime to airing when the episode already exists', async () => {
    const { service, prisma } = makeService()
    prisma.anime.findUnique.mockReset().mockResolvedValue({
      airedEpisodes: 12,
      status: 'FINISHED',
      totalEpisodes: 12,
    })
    prisma.episode.findUnique.mockResolvedValue({
      id: 'episode-12',
      number: 12,
      provisional: false,
    })

    await service.ensureEpisode('anime-1', 12)

    expect(prisma.anime.update).not.toHaveBeenCalled()
  })

  it('keeps aired episodes unchanged for an out-of-range provisional episode', async () => {
    const { service, prisma, animeUpdates } = makeService()
    prisma.anime.findUnique.mockReset().mockResolvedValue({
      airedEpisodes: 14,
      status: 'FINISHED',
      totalEpisodes: 14,
    })
    prisma.episode.findUnique.mockResolvedValue(null)

    const result = await service.ensureEpisode('anime-1', 24)

    expect(result).toMatchObject({ number: 24, provisional: true })
    expect(animeUpdates).toEqual([
      {
        where: { id: 'anime-1' },
        data: { airedEpisodes: 14, status: 'FINISHED' },
      },
    ])
  })

  it('auto-imports a high-confidence Bangumi search match', async () => {
    const { service, client, prisma } = makeService({
      search: [
        {
          id: 400602,
          name: '葬送のフリーレン',
          name_cn: '葬送的芙莉莲',
          date: '2023-09-29',
          eps: 28,
          images: { large: 'https://lain.bgm.tv/cover.jpg' },
          rating: { score: 8.6 },
        },
      ],
    })

    const result = await service.resolveByTitle('葬送的芙莉莲', { allowImport: true })

    expect(client.searchSubjects).toHaveBeenCalledWith('葬送的芙莉莲', 10)
    expect(result).toMatchObject({
      animeId: 'anime-1',
      imported: true,
      source: 'bangumi',
    })
    expect(prisma.animeAlias.createMany).toHaveBeenCalled()
  })

  it('auto-imports a partial title when it is the top search result', async () => {
    const { service, client, bangumi } = makeService({
      search: [
        {
          id: 400602,
          name: "Sousou no Frieren: Beyond Journey's End",
          name_cn: '葬送的芙莉莲',
          date: '2023-09-29',
          eps: 28,
          images: null,
          rating: null,
        },
        {
          id: 999,
          name: 'Bocchi the Rock!',
          name_cn: '孤独摇滚！',
          date: '2022-10-09',
          eps: 12,
          images: null,
          rating: null,
        },
      ],
    })

    const result = await service.resolveByTitle('Frieren', { allowImport: true })

    expect(client.searchSubjects).toHaveBeenCalledWith('Frieren', 10)
    expect(result).toMatchObject({
      animeId: 'anime-1',
      imported: true,
      source: 'bangumi',
    })
    expect(result?.confidence).toBeGreaterThanOrEqual(0.7)
    expect(result?.confidence).toBeLessThan(0.8)
    expect(bangumi.syncSubject).toHaveBeenCalledWith(400602)
  })

  it('matches an English release title through a Bangumi subject alias', async () => {
    const { service, client, bangumi } = makeService({
      search: [
        {
          id: 337459,
          name: 'アオアシ',
          name_cn: '青之芦苇',
          date: '2022-04-09',
          eps: 24,
          images: null,
          rating: null,
        },
        {
          id: 555605,
          name: 'アオアシ Season 2',
          name_cn: '青之芦苇 第二季',
          date: '2026-10-04',
          eps: null,
          images: null,
          rating: null,
        },
      ],
      subject: {
        id: 555605,
        name: 'アオアシ Season 2',
        name_cn: '青之芦苇 第二季',
        date: '2026-10-04',
        infobox: [{ key: '别名', value: [{ v: 'Ao Ashi Season 2' }] }],
      },
    })

    const result = await service.resolveByTitle('Ao Ashi', {
      allowImport: true,
      season: 2,
    })

    expect(client.getSubject).toHaveBeenCalledWith(555605)
    expect(result).toMatchObject({
      animeId: 'anime-1',
      imported: true,
      source: 'bangumi',
    })
    expect(result?.confidence).toBeGreaterThanOrEqual(0.8)
    expect(bangumi.syncSubject).toHaveBeenCalledWith(555605)
  })

  it('still rejects a close first-result race', async () => {
    const { service, bangumi } = makeService({
      search: [
        {
          id: 1,
          name: "Frieren: Beyond Journey's End The Movie",
          name_cn: null,
          date: '2023-09-29',
          eps: 28,
          images: null,
          rating: null,
        },
        {
          id: 2,
          name: "Frieren: Beyond Journey's End The Animation",
          name_cn: null,
          date: '2023-09-29',
          eps: 28,
          images: null,
          rating: null,
        },
      ],
    })

    const result = await service.resolveByTitle('Frieren', { allowImport: true })

    expect(result).toBeNull()
    expect(bangumi.syncSubject).not.toHaveBeenCalled()
  })

  it('does not import when the Bangumi match is ambiguous', async () => {
    const { service, bangumi } = makeService({
      search: [
        {
          id: 1,
          name: '葬送のフリーレン',
          name_cn: '葬送的芙莉莲',
          date: '2023-09-29',
          eps: 28,
          images: null,
          rating: null,
        },
        {
          id: 2,
          name: '葬送のフリーレン',
          name_cn: '葬送的芙莉莲',
          date: '2024-01-01',
          eps: 12,
          images: null,
          rating: null,
        },
      ],
    })

    const result = await service.resolveByTitle('葬送的芙莉莲', { allowImport: true })

    expect(result).toBeNull()
    expect(bangumi.syncSubject).not.toHaveBeenCalled()
  })

  it('does not search Bangumi when imports are disabled', async () => {
    const { service, client } = makeService()

    const result = await service.resolveByTitle('未知番剧', { allowImport: false })

    expect(result).toBeNull()
    expect(client.searchSubjects).not.toHaveBeenCalled()
  })
})
