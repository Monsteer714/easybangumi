import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AnimeStatus, Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import type { BangumiEpisode, BangumiSubject } from '../bangumi/bangumi.client'
import { BangumiClient } from '../bangumi/bangumi.client'
import { BangumiService, type CoverProcessor } from './bangumi.service'
import episodesFixture from './__fixtures__/bangumi-episodes.json'
import subjectFixture from './__fixtures__/bangumi-subject.json'

const SUBJECT_ID = 400602
const COVER_BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function createPrismaMock(existingSlug?: string) {
  // Model the upsert so the test observes whether an update overwrites the stored slug.
  let slug = existingSlug ?? null
  const animeUpsert = vi.fn(async (args: Prisma.AnimeUpsertArgs) => {
    if (slug === null) {
      slug = args.create.slug
    } else if (typeof args.update?.slug === 'string') {
      slug = args.update.slug
    }
    return { id: 'anime-1', slug }
  })
  const episodeUpsert = vi.fn(async (_args: Prisma.EpisodeUpsertArgs) => ({}))
  const tx = {
    anime: { upsert: animeUpsert },
    episode: { upsert: episodeUpsert },
  }
  const prisma = {
    ...tx,
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  }
  return {
    prisma: prisma as unknown as PrismaService,
    animeUpsert,
    episodeUpsert,
  }
}

describe('BangumiService', () => {
  let mediaRoot: string
  let coverAvailable: boolean

  beforeEach(async () => {
    mediaRoot = await mkdtemp(path.join(tmpdir(), 'easybangumi-catalog-'))
    coverAvailable = true
  })

  afterEach(async () => {
    await rm(mediaRoot, { recursive: true, force: true })
  })

  function createService(options?: {
    existingSlug?: string
    coverProcessor?: CoverProcessor
    bannerCoverProcessor?: CoverProcessor
    subject?: unknown
    episodes?: BangumiEpisode[]
  }) {
    const subject = options?.subject ?? subjectFixture
    const episodes = options?.episodes ?? (episodesFixture as unknown as BangumiEpisode[])
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
      const url = requestUrl(input)
      if (url.includes(`/v0/subjects/${SUBJECT_ID}`)) {
        return jsonResponse(subject)
      }
      if (url.includes('/v0/episodes')) {
        const validCount = episodes.filter(
          (episode) => typeof episode.id === 'number' && Number.isFinite(episode.id),
        ).length
        return jsonResponse({
          data: episodes,
          total: validCount,
          limit: 100,
          offset: 0,
        })
      }
      if (url.startsWith('https://lain.bgm.tv/')) {
        if (!coverAvailable) return new Response('unavailable', { status: 500 })
        return new Response(COVER_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        })
      }
      return new Response('not found', { status: 404 })
    })

    const client = new BangumiClient({
      baseUrl: 'https://api.bgm.tv',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => 0,
      minIntervalMs: 0,
      cacheTtlMs: 0,
    })
    const prismaMock = createPrismaMock(options?.existingSlug)
    const coverProcessor = options?.coverProcessor ?? (async (buffer: Buffer) => buffer)
    const bannerCoverProcessor = options?.bannerCoverProcessor ?? (async (buffer: Buffer) => buffer)
    const service = new BangumiService(prismaMock.prisma, client, {
      mediaRoot,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => new Date('2026-12-04T00:00:00.000Z'),
      coverProcessor,
      bannerCoverProcessor,
    })

    return { service, fetchImpl, coverProcessor, bannerCoverProcessor, ...prismaMock }
  }

  it('maps a Bangumi subject and episodes into idempotent upserts', async () => {
    const { service, animeUpsert, episodeUpsert } = createService()

    const result = await service.syncSubject(SUBJECT_ID)

    expect(result).toEqual({
      animeId: 'anime-1',
      slug: `bgm-${SUBJECT_ID}`,
      episodeCount: 3,
      coverDownloaded: true,
    })

    expect(animeUpsert).toHaveBeenCalledTimes(1)
    const animeArgs = animeUpsert.mock.calls[0]?.[0]
    expect(animeArgs?.where).toEqual({ bangumiId: SUBJECT_ID })
    expect(animeArgs?.create).toMatchObject({
      bangumiId: SUBJECT_ID,
      slug: `bgm-${SUBJECT_ID}`,
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: "Frieren: Beyond Journey's End",
      synopsis: '勇者一行打倒魔王后的故事。\n\n芙莉莲踏上旅程。',
      year: 2023,
      season: '夏',
      status: AnimeStatus.AIRING,
      weekday: 5,
      airTime: '23:00',
      totalEpisodes: 28,
      airedEpisodes: 2,
      studio: 'MADHOUSE',
      source: '漫画改',
      rating: 8.6,
      rank: 100,
      votes: 5000,
      coverPath: `/media/covers/bgm-${SUBJECT_ID}.jpg`,
      bannerCoverPath: `/media/covers/bgm-${SUBJECT_ID}-banner.jpg`,
    })
    expect(animeArgs?.create).not.toHaveProperty('animeId')
    expect((animeArgs?.create as { genres: string[] }).genres).toEqual(
      expect.arrayContaining(['奇幻', '漫画改', '治愈', 'TV']),
    )
    expect((animeArgs?.create as unknown as { tags: unknown[] }).tags).toEqual(
      expect.arrayContaining([{ name: '奇幻', count: 800 }]),
    )

    expect(episodeUpsert).toHaveBeenCalledTimes(3)
    const firstEpisode = episodeUpsert.mock.calls[0]?.[0]
    expect(firstEpisode?.where).toEqual({
      animeId_number: { animeId: 'anime-1', number: 1 },
    })
    expect(firstEpisode?.create).toMatchObject({
      animeId: 'anime-1',
      bangumiEpisodeId: 1001,
      number: 1,
      sort: 1,
      title: '启程之章',
      titleJa: '旅立ちの章',
      airDate: new Date('2023-09-29T00:00:00.000Z'),
      durationSec: 1440,
    })
    expect(firstEpisode?.update).toMatchObject({ bangumiEpisodeId: 1001 })
    const thirdEpisode = episodeUpsert.mock.calls[2]?.[0]
    expect(thirdEpisode?.create).toMatchObject({
      bangumiEpisodeId: 1003,
      number: 3,
      title: '未来の章',
      titleJa: '未来の章',
      airDate: new Date('2099-01-01T00:00:00.000Z'),
    })
    expect(thirdEpisode?.update).toMatchObject({ bangumiEpisodeId: 1003 })

    const cover = await readFile(path.join(mediaRoot, 'covers', `bgm-${SUBJECT_ID}.jpg`))
    expect(cover).toEqual(Buffer.from(COVER_BYTES))
    const bannerCover = await readFile(
      path.join(mediaRoot, 'covers', `bgm-${SUBJECT_ID}-banner.jpg`),
    )
    expect(bannerCover).toEqual(Buffer.from(COVER_BYTES))
  })

  it('sizes a season from eps instead of a cross-cour total_episodes', async () => {
    const { service, animeUpsert } = createService({
      subject: { ...subjectFixture, eps: 13, total_episodes: 27 },
    })

    await service.syncSubject(SUBJECT_ID)

    expect(animeUpsert.mock.calls[0]?.[0].create).toMatchObject({
      totalEpisodes: 13,
    })
  })

  it('preserves an existing custom slug across repeated syncs', async () => {
    const { service, animeUpsert } = createService({ existingSlug: 'frieren' })

    const first = await service.syncSubject(SUBJECT_ID)
    const second = await service.syncSubject(SUBJECT_ID)

    expect(first.slug).toBe('frieren')
    expect(second.slug).toBe('frieren')
    expect(animeUpsert).toHaveBeenCalledTimes(2)
    for (const [args] of animeUpsert.mock.calls) {
      expect(args.create).toMatchObject({ slug: `bgm-${SUBJECT_ID}` })
      expect(args.update).not.toHaveProperty('slug')
    }
  })

  it('normalizes the downloaded cover and keeps a native banner derivative', async () => {
    const coverProcessor = vi.fn<CoverProcessor>(async () => Buffer.from('normalized-cover'))
    const bannerCoverProcessor = vi.fn<CoverProcessor>(async () =>
      Buffer.from('native-banner-cover'),
    )
    const { service } = createService({ coverProcessor, bannerCoverProcessor })

    const result = await service.syncSubject(SUBJECT_ID)

    expect(result.coverDownloaded).toBe(true)
    expect(coverProcessor).toHaveBeenCalledTimes(1)
    expect(coverProcessor.mock.calls[0]?.[0]).toEqual(Buffer.from(COVER_BYTES))
    expect(bannerCoverProcessor).toHaveBeenCalledTimes(1)
    expect(bannerCoverProcessor.mock.calls[0]?.[0]).toEqual(Buffer.from(COVER_BYTES))
    const cover = await readFile(path.join(mediaRoot, 'covers', `bgm-${SUBJECT_ID}.jpg`))
    expect(cover.toString()).toBe('normalized-cover')
    const bannerCover = await readFile(
      path.join(mediaRoot, 'covers', `bgm-${SUBJECT_ID}-banner.jpg`),
    )
    expect(bannerCover.toString()).toBe('native-banner-cover')
  })

  it('keeps the standard cover when banner normalization fails', async () => {
    const coverProcessor = vi.fn<CoverProcessor>(async () => Buffer.from('normalized-cover'))
    const bannerCoverProcessor = vi.fn<CoverProcessor>(async () => {
      throw new Error('ffmpeg failed')
    })
    const { service, animeUpsert } = createService({ coverProcessor, bannerCoverProcessor })

    const result = await service.syncSubject(SUBJECT_ID)

    expect(result.coverDownloaded).toBe(true)
    const animeArgs = animeUpsert.mock.calls[0]?.[0]
    expect(animeArgs?.create).toMatchObject({
      coverPath: `/media/covers/bgm-${SUBJECT_ID}.jpg`,
    })
    expect(animeArgs?.create).not.toHaveProperty('bannerCoverPath')
    expect(animeArgs?.update).not.toHaveProperty('bannerCoverPath')
    await expect(
      readFile(path.join(mediaRoot, 'covers', `bgm-${SUBJECT_ID}-banner.jpg`)),
    ).rejects.toThrow()
  })

  it('backfills only the banner derivative with a safe filename stem', async () => {
    const bannerCoverProcessor = vi.fn<CoverProcessor>(async () =>
      Buffer.from('native-banner-cover'),
    )
    const { service } = createService({ bannerCoverProcessor })

    const result = await service.syncBannerCover(SUBJECT_ID, 'frieren')
    expect(result).toBe('/media/covers/frieren-banner.jpg')
    expect(bannerCoverProcessor).toHaveBeenCalledTimes(1)
    const banner = await readFile(path.join(mediaRoot, 'covers', 'frieren-banner.jpg'))
    expect(banner.toString()).toBe('native-banner-cover')

    const unsafe = await service.syncBannerCover(SUBJECT_ID, '../escape')
    expect(unsafe).toBe(`/media/covers/bgm-${SUBJECT_ID}-banner.jpg`)
    await expect(readFile(path.join(mediaRoot, 'covers', 'escape-banner.jpg'))).rejects.toThrow()
  })

  it('keeps the cover path absent when download fails', async () => {
    coverAvailable = false
    const { service, animeUpsert } = createService()

    const result = await service.syncSubject(SUBJECT_ID)

    expect(result.coverDownloaded).toBe(false)
    const animeArgs = animeUpsert.mock.calls[0]?.[0]
    expect(animeArgs?.create).not.toHaveProperty('coverPath')
    expect(animeArgs?.update).not.toHaveProperty('coverPath')
    expect(animeArgs?.create).not.toHaveProperty('bannerCoverPath')
    expect(animeArgs?.update).not.toHaveProperty('bannerCoverPath')
  })

  it('skips the cover when normalization fails', async () => {
    const coverProcessor = vi.fn<CoverProcessor>(async () => {
      throw new Error('ffmpeg failed')
    })
    const { service, animeUpsert } = createService({ coverProcessor })

    const result = await service.syncSubject(SUBJECT_ID)

    expect(result.coverDownloaded).toBe(false)
    const animeArgs = animeUpsert.mock.calls[0]?.[0]
    expect(animeArgs?.create).not.toHaveProperty('coverPath')
    await expect(
      readFile(path.join(mediaRoot, 'covers', `bgm-${SUBJECT_ID}.jpg`)),
    ).rejects.toThrow()
  })

  it('updates a differing valid episode id from the Bangumi catalog', async () => {
    const episodes = (episodesFixture as unknown as BangumiEpisode[]).map((episode, index) =>
      index === 0 ? { ...episode, id: 9001 } : episode,
    )
    const { service, episodeUpsert } = createService({ episodes })

    await service.syncSubject(SUBJECT_ID)

    const firstEpisode = episodeUpsert.mock.calls[0]?.[0]
    expect(firstEpisode?.create).toMatchObject({ bangumiEpisodeId: 9001 })
    expect(firstEpisode?.update).toMatchObject({ bangumiEpisodeId: 9001 })
  })

  it('never clears an existing valid episode id when a partial response lacks or invalidates the id', async () => {
    const episodes = (episodesFixture as unknown as BangumiEpisode[]).map((episode, index) => {
      if (index === 0) return { ...episode, id: 0 }
      return episode
    })
    const { service, episodeUpsert } = createService({ episodes })

    await service.syncSubject(SUBJECT_ID)

    expect(episodeUpsert).toHaveBeenCalledTimes(3)
    const invalidIdEpisode = episodeUpsert.mock.calls[0]?.[0]
    expect(invalidIdEpisode?.create).toMatchObject({ bangumiEpisodeId: null })
    expect(invalidIdEpisode?.update).not.toHaveProperty('bangumiEpisodeId')
    expect(episodeUpsert.mock.calls[1]?.[0].update).toMatchObject({ bangumiEpisodeId: 1002 })
  })

  it('skips an episode entirely when the response payload has no valid id', async () => {
    const episodes = [
      { ...(episodesFixture[0] as unknown as BangumiEpisode), id: undefined as unknown as number },
      episodesFixture[1] as unknown as BangumiEpisode,
    ]
    const { service, episodeUpsert } = createService({ episodes })

    await service.syncSubject(SUBJECT_ID)

    expect(episodeUpsert).toHaveBeenCalledTimes(1)
    expect(episodeUpsert.mock.calls[0]?.[0].where).toEqual({
      animeId_number: { animeId: 'anime-1', number: 2 },
    })
  })

  it('maps fixture JSON through the typed subject shape', () => {
    // Compile-time guard: the fixture intentionally mirrors the v0 payload.
    const subject = subjectFixture as unknown as BangumiSubject
    const episodes = episodesFixture as unknown as BangumiEpisode[]
    expect(subject.id).toBe(SUBJECT_ID)
    expect(episodes).toHaveLength(3)
  })
})
