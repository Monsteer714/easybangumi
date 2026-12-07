import { NotFoundException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import { IdentifyService, titleVariants } from './identify.service'

interface Candidate {
  id: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  year: number | null
  totalEpisodes: number | null
}

const frieren: Candidate = {
  id: 'anime-frieren',
  titleCn: '葬送的芙莉莲',
  titleJa: '葬送のフリーレン',
  titleRomaji: 'Sousou no Frieren',
  year: 2023,
  totalEpisodes: 28,
}

const frierenSeason2: Candidate = {
  id: 'anime-frieren-s2',
  titleCn: '葬送的芙莉莲 第2季',
  titleJa: '葬送のフリーレン 第2期',
  titleRomaji: 'Sousou no Frieren Season 2',
  year: 2024,
  totalEpisodes: 28,
}

function createPrismaMock(candidates: Candidate[] = []) {
  return {
    anime: {
      findMany: vi.fn(async () => candidates),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const candidate = candidates.find((item) => item.id === where.id)
        return candidate ? { id: candidate.id, titleCn: candidate.titleCn } : null
      }),
    },
  }
}

function createService(candidates: Candidate[] = []) {
  const prisma = createPrismaMock(candidates)
  return {
    prisma,
    service: new IdentifyService(prisma as unknown as PrismaService),
  }
}

describe('IdentifyService', () => {
  describe('parseReleaseName', () => {
    const { service } = createService()

    it('parses group, title, episode and resolution from a dash-style release', () => {
      const parsed = service.parseReleaseName(
        '[SubsPlease] Sousou no Frieren - 01 (1080p) [ABCD1234].mkv',
      )

      expect(parsed).toMatchObject({
        title: 'Sousou no Frieren',
        normalizedTitle: 'sousou no frieren',
        group: 'SubsPlease',
        season: null,
        episode: 1,
        resolution: '1080p',
        year: null,
      })
    })

    it('parses Chinese episode markers', () => {
      const parsed = service.parseReleaseName('葬送的芙莉莲 第01话 1080p.mkv')

      expect(parsed).toMatchObject({
        title: '葬送的芙莉莲',
        episode: 1,
        resolution: '1080p',
      })
    })

    it('parses SxxExx season and episode', () => {
      const parsed = service.parseReleaseName('Sousou no Frieren S01E12 1080p.mkv')

      expect(parsed).toMatchObject({
        title: 'Sousou no Frieren',
        season: 1,
        episode: 12,
      })
    })

    it('parses bracket-style releases', () => {
      const parsed = service.parseReleaseName(
        '[Nekomoe kissaten][Sousou no Frieren][01][1080p][CHS].mkv',
      )

      expect(parsed).toMatchObject({
        title: 'Sousou no Frieren',
        group: 'Nekomoe kissaten',
        episode: 1,
        resolution: '1080p',
      })
    })

    it('parses ordinal seasons and strips them from the title', () => {
      const parsed = service.parseReleaseName(
        'Sousou no Frieren 2nd Season - 05 [1080p].mkv',
      )

      expect(parsed).toMatchObject({
        title: 'Sousou no Frieren',
        season: 2,
        episode: 5,
      })
    })

    it('ignores year brackets and picks the episode bracket', () => {
      const parsed = service.parseReleaseName('[Group] Title [2023][1080p][01].mkv')

      expect(parsed).toMatchObject({
        title: 'Title',
        episode: 1,
        year: 2023,
        resolution: '1080p',
      })
    })

    it('parses v2 suffixes, Chinese seasons, EP tokens and trailing numbers', () => {
      expect(service.parseReleaseName('[Group] Title - 01v2 [720p]')).toMatchObject({
        title: 'Title',
        episode: 1,
      })
      expect(service.parseReleaseName('Title 第2季 第03话')).toMatchObject({
        title: 'Title',
        season: 2,
        episode: 3,
      })
      expect(service.parseReleaseName('Title EP05 1080p')).toMatchObject({
        title: 'Title',
        episode: 5,
      })
      expect(service.parseReleaseName('[Group] Title 05 [1080p]')).toMatchObject({
        title: 'Title',
        episode: 5,
      })
    })

    it('parses star-delimited fansub releases without bracketed groups', () => {
      const parsed = service.parseReleaseName(
        '六四位元字幕组★与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru★09★1920x1080★AVC AAC MP4★繁体中文',
      )

      expect(parsed).toMatchObject({
        title: '与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru',
        group: '六四位元字幕组',
        episode: 9,
        resolution: '1080p',
        year: null,
      })
    })

    it('tries the Latin part of a mixed title before the full release title', () => {
      expect(
        titleVariants('与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru'),
      ).toEqual([
        'Dark Summoner to Dekiteiru',
        '与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru',
      ])
    })

    it('does not split pure Latin slash titles into fragments', () => {
      expect(titleVariants('Fate/Zero')).toEqual(['Fate/Zero'])
    })

    it('does not treat resolution dimensions as a release year', () => {
      expect(service.parseReleaseName('Title 1920×1080')).toMatchObject({
        title: 'Title',
        resolution: '1080p',
        year: null,
      })
    })

    it('falls back to the supplied title when the filename has no usable title', () => {
      const parsed = service.parseReleaseName('[1080p][ABCD1234].mkv', 'Fallback Title')

      expect(parsed.title).toBe('Fallback Title')
      expect(parsed.episode).toBeNull()
    })
  })

  describe('identify', () => {
    it('auto-matches when title, year and episode count agree', async () => {
      const { service } = createService([frieren])

      const result = await service.identify(
        '[SubsPlease] Sousou no Frieren S01E12 (2023) [1080p].mkv',
      )

      expect(result).toEqual({
        animeId: 'anime-frieren',
        episodeNumber: 12,
        confidence: 1,
        needsReview: false,
        candidateTitle: '葬送的芙莉莲',
      })
    })

    it('auto-matches a partial title at the lowered threshold', async () => {
      const { service } = createService([frieren])

      const result = await service.identify(
        '[SubsPlease] Frieren - 01 (1080p).mkv',
      )

      expect(result).toMatchObject({
        animeId: 'anime-frieren',
        episodeNumber: 1,
        needsReview: false,
        candidateTitle: '葬送的芙莉莲',
      })
      expect(result.confidence).toBeGreaterThanOrEqual(0.8)
      expect(result.confidence).toBeLessThan(0.9)
    })

    it('routes a partial title across multiple seasons to review', async () => {
      const { service } = createService([frieren, frierenSeason2])

      const result = await service.identify(
        '[SubsPlease] Frieren - 01 (1080p).mkv',
      )

      expect(result).toMatchObject({
        episodeNumber: 1,
        needsReview: true,
      })
    })

    it('requires review when no candidate matches', async () => {
      const { service } = createService([frieren])

      const result = await service.identify(
        '[Group] Totally Different Show - 01 [1080p].mkv',
      )

      expect(result.animeId).toBeNull()
      expect(result.confidence).toBe(0)
      expect(result.needsReview).toBe(true)
    })

    it('uses the parsed season to choose between same-title candidates', async () => {
      const { service } = createService([frieren, frierenSeason2])

      const result = await service.identify(
        '[SubsPlease] Sousou no Frieren S02E05 (2024) [1080p].mkv',
      )

      expect(result).toEqual({
        animeId: 'anime-frieren-s2',
        episodeNumber: 5,
        confidence: 1,
        needsReview: false,
        candidateTitle: '葬送的芙莉莲 第2季',
      })
    })

    it('does not match an explicit season to an unmarked season-one candidate', async () => {
      const { service } = createService([frieren])

      const result = await service.identify(
        '[SubsPlease] Sousou no Frieren S02E05 (2024) [1080p].mkv',
      )

      expect(result).toMatchObject({
        animeId: null,
        episodeNumber: 5,
        confidence: 0,
        needsReview: true,
      })
    })

    it('routes ambiguous same-title/different-season candidates to review', async () => {
      const { service } = createService([frieren, frierenSeason2])

      const result = await service.identify(
        '[SubsPlease] Sousou no Frieren - 05 (2024) [1080p].mkv',
      )

      expect(result).toMatchObject({
        animeId: 'anime-frieren-s2',
        episodeNumber: 5,
        needsReview: true,
      })
    })

    it('requires review when the catalog search returns nothing', async () => {
      const { service } = createService([])

      const result = await service.identify('[Group] Unknown Show - 03.mkv')

      expect(result).toMatchObject({
        animeId: null,
        episodeNumber: 3,
        needsReview: true,
        candidateTitle: null,
      })
    })

    it('honors an explicit anime id and reports the parsed episode', async () => {
      const { service } = createService([frieren])

      const result = await service.identify('[Group] Whatever - 03.mkv', {
        animeId: 'anime-frieren',
      })

      expect(result).toEqual({
        animeId: 'anime-frieren',
        episodeNumber: 3,
        confidence: 1,
        needsReview: false,
        candidateTitle: '葬送的芙莉莲',
      })
    })

    it('rejects an explicit anime id that does not exist', async () => {
      const { service } = createService([frieren])

      await expect(
        service.identify('[Group] Whatever - 03.mkv', { animeId: 'missing' }),
      ).rejects.toBeInstanceOf(NotFoundException)
    })
  })
})
