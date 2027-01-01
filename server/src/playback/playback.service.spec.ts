import { NotFoundException } from '@nestjs/common'
import { MediaState } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaService } from '../prisma/prisma.service'
import {
  normalizeFailureReason,
  normalizeSubtitleTracks,
  PlaybackService,
  toMediaUrl,
} from './playback.service'

const anime = {
  id: 'a1',
  slug: 'frieren',
  titleCn: '葬送的芙莉莲',
  titleJa: '葬送のフリーレン',
  titleRomaji: 'Sousou no Frieren',
  coverPath: 'covers/a1.jpg',
  year: 2023,
  season: 'FALL',
  status: 'FINISHED' as const,
  totalEpisodes: 28,
  airedEpisodes: 28,
}

const episode = (mediaSource: unknown) => ({
  id: 'ep1',
  number: 1,
  title: '冒险的结束',
  titleJa: '冒険の終わり',
  airDate: new Date('2023-09-29T00:00:00Z'),
  durationSec: 1440,
  anime,
  mediaSource,
})

function createPrismaMock() {
  return {
    episode: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    watchProgress: { findUnique: vi.fn() },
  }
}

describe('playback path normalization', () => {
  it.each([
    ['hls/anime/ep/master.m3u8', '/media/hls/anime/ep/master.m3u8'],
    ['/media/hls/anime/ep/master.m3u8', '/media/hls/anime/ep/master.m3u8'],
    ['media/hls/anime/ep/master.m3u8', '/media/hls/anime/ep/master.m3u8'],
    ['anime/ep/master.m3u8', '/media/anime/ep/master.m3u8'],
    ['hls\\anime\\ep\\master.m3u8', '/media/hls/anime/ep/master.m3u8'],
    ['hls/anime/./ep/../ep/master.m3u8', '/media/hls/anime/ep/master.m3u8'],
    ['imports/ep.mp4', '/media/imports/ep.mp4'],
    ['ep.mp4', '/media/ep.mp4'],
    ['hls/anime/ep name/master.m3u8', '/media/hls/anime/ep%20name/master.m3u8'],
    ['..\\..\\secret.mp4', null],
    ['../secret.mp4', null],
    ['/etc/passwd', null],
    ['/media/../secret.mp4', null],
    ['https://evil.example/video.m3u8', null],
    ['//evil.example/video.m3u8', null],
    ['%2e%2e/secret.mp4', null],
    ['hls/anime/ep/master.m3u8?token=abc', null],
    ['', null],
  ])('normalizes %s', (input, expected) => {
    expect(toMediaUrl(input)).toBe(expected)
  })

  it('keeps only the first line of a failure reason', () => {
    expect(
      normalizeFailureReason(
        'Transcode failed: invalid data\n    at ChildProcess.<anonymous> (x.js:1:2)',
      ),
    ).toBe('Transcode failed: invalid data')
    expect(normalizeFailureReason('   at stack frame only')).toBeNull()
    expect(normalizeFailureReason(null)).toBeNull()
    expect(
      normalizeFailureReason('{"message":"ffmpeg failed","stack":"Error: boom\\n    at x"}'),
    ).toBe('ffmpeg failed')
  })

  it('normalizes subtitle paths and drops unsafe tracks', () => {
    expect(
      normalizeSubtitleTracks([
        {
          label: '简体中文',
          language: 'zh',
          src: 'subtitles/ep1/zh.vtt',
          default: true,
          source: 'internal',
          format: 'vtt',
        },
        { label: 'English', lang: 'en', url: '/media/subtitles/ep1/en.vtt' },
        { label: 'Bad', src: '../../../etc/passwd' },
        { label: 'No source' },
        'not-a-track',
      ]),
    ).toEqual([
      {
        src: '/media/subtitles/ep1/zh.vtt',
        label: '简体中文',
        language: 'zh',
        default: true,
        source: 'internal',
        format: 'vtt',
      },
      { src: '/media/subtitles/ep1/en.vtt', label: 'English', lang: 'en' },
    ])
  })
})

describe('PlaybackService', () => {
  let prisma: ReturnType<typeof createPrismaMock>
  let service: PlaybackService

  beforeEach(() => {
    prisma = createPrismaMock()
    service = new PlaybackService(prisma as unknown as PrismaService)
  })

  it('returns a ready payload with normalized media URLs', async () => {
    prisma.episode.findUnique.mockResolvedValue(
      episode({
        id: 'ms1',
        state: MediaState.READY,
        hlsPath: 'hls/a1/ep1/master.m3u8',
        directPath: 'imports/ep1.mp4',
        posterPath: 'covers/a1.jpg',
        subtitleTracks: [{ label: '简体中文', language: 'zh', src: 'subtitles/ep1/zh.vtt' }],
        trickplayPath: 'trickplay/ep1/index.vtt',
        width: 1920,
        height: 1080,
        bitrateKbps: 5000,
        error: null,
      }),
    )
    const progress = {
      positionSec: 300,
      durationSec: 1440,
      completed: false,
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    }
    prisma.watchProgress.findUnique.mockResolvedValue(progress)

    const result = await service.byEpisodeId('u1', 'ep1')

    expect(result).toMatchObject({
      ready: true,
      hlsUrl: '/media/hls/a1/ep1/master.m3u8',
      directUrl: '/media/imports/ep1.mp4',
      subtitles: [{ src: '/media/subtitles/ep1/zh.vtt', label: '简体中文', language: 'zh' }],
      trickplayUrl: '/media/trickplay/ep1/index.vtt',
      durationSec: 1440,
      width: 1920,
      height: 1080,
      episode: { id: 'ep1', number: 1 },
      anime: { id: 'a1', slug: 'frieren' },
      mediaSource: {
        id: 'ms1',
        state: MediaState.READY,
        posterUrl: '/media/covers/a1.jpg',
        width: 1920,
        height: 1080,
        bitrateKbps: 5000,
      },
      progress,
    })
    expect(prisma.episode.findUnique).toHaveBeenCalledWith({
      where: { id: 'ep1' },
      include: { anime: true, mediaSource: true },
    })
    expect(prisma.watchProgress.findUnique).toHaveBeenCalledWith({
      where: { userId_episodeId: { userId: 'u1', episodeId: 'ep1' } },
      select: { positionSec: true, durationSec: true, completed: true, updatedAt: true },
    })
  })

  it('derives completed for legacy rows at or above 90%', async () => {
    prisma.episode.findUnique.mockResolvedValue(
      episode({
        id: 'ms1',
        state: MediaState.READY,
        hlsPath: 'hls/a1/ep1/master.m3u8',
        directPath: null,
        posterPath: null,
        subtitleTracks: [],
        trickplayPath: null,
        width: 1920,
        height: 1080,
        bitrateKbps: 5000,
        error: null,
      }),
    )
    prisma.watchProgress.findUnique.mockResolvedValue({
      positionSec: 900,
      durationSec: 1000,
      completed: false,
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    })

    const result = await service.byEpisodeId('u1', 'ep1')

    expect(result).toMatchObject({
      ready: true,
      progress: {
        positionSec: 900,
        durationSec: 1000,
        completed: true,
      },
    })
  })

  it.each([null, { id: 'ms1', state: MediaState.PENDING }])(
    'reports processing when there is no ready source',
    async (source) => {
      prisma.episode.findUnique.mockResolvedValue(episode(source))

      await expect(service.byEpisodeId('u1', 'ep1')).resolves.toEqual({
        ready: false,
        reason: 'processing',
      })
    },
  )

  it('reports a sanitized failure reason without stack traces', async () => {
    prisma.episode.findUnique.mockResolvedValue(
      episode({
        id: 'ms1',
        state: MediaState.FAILED,
        error:
          'ffmpeg exited with code 1\n    at ChildProcess.<anonymous> (/srv/app/worker.js:1:2)',
        hlsPath: null,
        directPath: null,
        posterPath: null,
        subtitleTracks: null,
        trickplayPath: null,
        width: null,
        height: null,
        bitrateKbps: null,
      }),
    )

    const result = await service.byEpisodeId('u1', 'ep1')

    expect(result).toEqual({
      ready: false,
      reason: 'failed',
      error: 'ffmpeg exited with code 1',
    })
    expect(JSON.stringify(result)).not.toContain('at ChildProcess')
  })

  it('reports failure for a READY source with no playable path', async () => {
    prisma.episode.findUnique.mockResolvedValue(
      episode({
        id: 'ms1',
        state: MediaState.READY,
        hlsPath: null,
        directPath: '../secret.mp4',
        posterPath: null,
        subtitleTracks: null,
        trickplayPath: null,
        width: null,
        height: null,
        bitrateKbps: null,
        error: null,
      }),
    )

    await expect(service.byEpisodeId('u1', 'ep1')).resolves.toEqual({
      ready: false,
      reason: 'failed',
      error: 'Media source has no playable file.',
    })
  })

  it('looks up by anime slug and episode number', async () => {
    prisma.episode.findFirst.mockResolvedValue(
      episode({
        id: 'ms1',
        state: MediaState.READY,
        hlsPath: 'hls/a1/ep1/master.m3u8',
        directPath: null,
        posterPath: null,
        subtitleTracks: null,
        trickplayPath: null,
        width: 1920,
        height: 1080,
        bitrateKbps: 5000,
        error: null,
      }),
    )

    const result = await service.byAnimeEpisode('u1', 'frieren', 1)

    expect(result).toMatchObject({
      ready: true,
      hlsUrl: '/media/hls/a1/ep1/master.m3u8',
      progress: null,
    })
    expect(prisma.episode.findFirst).toHaveBeenCalledWith({
      where: { number: 1, anime: { slug: 'frieren' } },
      include: { anime: true, mediaSource: true },
    })
  })

  it('throws 404 for unknown episodes', async () => {
    prisma.episode.findUnique.mockResolvedValue(null)
    prisma.episode.findFirst.mockResolvedValue(null)

    await expect(service.byEpisodeId('u1', 'missing')).rejects.toBeInstanceOf(NotFoundException)
    await expect(service.byAnimeEpisode('u1', 'missing', 1)).rejects.toBeInstanceOf(
      NotFoundException,
    )
  })
})
