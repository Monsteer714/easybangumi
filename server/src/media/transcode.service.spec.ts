import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { MediaState } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../common/env'
import type { PrismaService } from '../prisma/prisma.service'
import { MediaService } from './media.service'
import type { MediaProbe, ProbeOptions, ProbeStream } from './probe'
import { TranscodeService, type MediaProcessRunner } from './transcode.service'

interface MediaWrite {
  state?: MediaState
  error?: string | null
  hlsPath?: string | null
  directPath?: string | null
  width?: number | null
  height?: number | null
  bitrateKbps?: number | null
  sizeBytes?: bigint | null
  subtitleTracks?: unknown
}

interface UpsertCall {
  where: { episodeId: string }
  create: MediaWrite & { episodeId?: string }
  update: MediaWrite
}

const EPISODE_ID = 'ep-1'
const ANIME_ID = 'anime-1'

function createPrismaMock() {
  return {
    episode: {
      findUnique: vi
        .fn<(args: { where: { id: string } }) => Promise<{ id: string; animeId: string } | null>>()
        .mockResolvedValue(null),
    },
    mediaSource: {
      findUnique: vi.fn<(args: { where: { episodeId: string } }) => Promise<unknown>>(),
      upsert: vi.fn<(args: UpsertCall) => Promise<UpsertCall>>(async (args) => args),
      update:
        vi.fn<(args: { where: { episodeId: string }; data: MediaWrite }) => Promise<unknown>>(),
    },
  }
}

function buildService(runner: MediaProcessRunner) {
  const prisma = createPrismaMock()
  const media = new MediaService(prisma as unknown as PrismaService)
  const service = new TranscodeService(prisma as unknown as PrismaService, media, runner)
  return { prisma, service }
}

function createRunner(probe: MediaProbe, options: { pgsProbe?: MediaProbe } = {}) {
  const probeMock = vi.fn<(filePath: string, options?: ProbeOptions) => Promise<MediaProbe>>(
    async (filePath) => {
      if (filePath.endsWith('.sup')) {
        return (
          options.pgsProbe ??
          makeProbe({
            streams: [
              subtitleStream({
                index: 0,
                codec: 'hdmv_pgs_subtitle',
                packetCount: 8,
              }),
            ],
          })
        )
      }
      return probe
    },
  )
  const runMock = vi.fn<(args: string[], timeoutMs: number) => Promise<void>>(async (args) => {
    const output = args[args.length - 1]
    if (!output) throw new Error('missing HLS master path')
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, '#EXTM3U\n')
  })
  const subtitleMock = vi.fn<(args: string[], timeoutMs: number) => Promise<void>>(async (args) => {
    const output = args[args.length - 1]
    if (!output) throw new Error('missing subtitle output path')
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, 'WEBVTT\n')
  })
  return {
    runner: { probe: probeMock, runFfmpeg: runMock, runSubtitleExtraction: subtitleMock },
    probeMock,
    runMock,
    subtitleMock,
  }
}

function videoStream(overrides: Partial<ProbeStream> = {}): ProbeStream {
  return {
    index: 0,
    type: 'video',
    codec: 'h264',
    profile: 'High',
    pixelFormat: 'yuv420p',
    width: 1920,
    height: 1080,
    bitrateKbps: 7_800,
    attachedPic: false,
    ...overrides,
  }
}

function audioStream(overrides: Partial<ProbeStream> = {}): ProbeStream {
  return {
    index: 1,
    type: 'audio',
    codec: 'aac',
    profile: 'LC',
    pixelFormat: null,
    width: null,
    height: null,
    bitrateKbps: 128,
    attachedPic: false,
    ...overrides,
  }
}

function subtitleStream(overrides: Partial<ProbeStream> = {}): ProbeStream {
  return {
    index: 2,
    type: 'subtitle',
    codec: 'ass',
    profile: null,
    pixelFormat: null,
    width: null,
    height: null,
    bitrateKbps: null,
    attachedPic: false,
    language: 'zh-Hans',
    title: '简体',
    default: false,
    forced: false,
    ...overrides,
  }
}

function makeProbe(overrides: Partial<MediaProbe> = {}): MediaProbe {
  return {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSec: 1_440,
    bitrateKbps: 8_000,
    sizeBytes: null,
    streams: [videoStream(), audioStream()],
    ...overrides,
  }
}

function lastUpsert(prisma: ReturnType<typeof createPrismaMock>): UpsertCall {
  const calls = prisma.mediaSource.upsert.mock.calls
  expect(calls.length).toBeGreaterThan(0)
  const last = calls[calls.length - 1]
  if (!last) throw new Error('missing mediaSource.upsert call')
  return last[0]
}

describe('TranscodeService', () => {
  let root: string
  let mediaRoot: string
  let downloadRoot: string
  const originalMediaRoot = env.MEDIA_ROOT
  const originalDownloadRoot = process.env.DOWNLOAD_ROOT

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'easybangumi-media-'))
    mediaRoot = join(root, 'media')
    downloadRoot = join(root, 'downloads')
    await mkdir(mediaRoot, { recursive: true })
    await mkdir(downloadRoot, { recursive: true })
    env.MEDIA_ROOT = mediaRoot
    process.env.DOWNLOAD_ROOT = downloadRoot
  })

  afterEach(async () => {
    env.MEDIA_ROOT = originalMediaRoot
    if (originalDownloadRoot === undefined) delete process.env.DOWNLOAD_ROOT
    else process.env.DOWNLOAD_ROOT = originalDownloadRoot
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('rejects a source path outside the allowed roots', async () => {
    const { runner, probeMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const outsidePath = join(root, 'outside.mp4')
    await writeFile(outsidePath, 'outside')

    await expect(
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath: outsidePath }),
    ).rejects.toThrow('Source path is outside allowed media roots')

    expect(probeMock).not.toHaveBeenCalled()
    expect(prisma.mediaSource.upsert).not.toHaveBeenCalled()
  })

  it('rejects a relative source path', async () => {
    const { runner } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })

    await expect(
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath: 'episode.mp4' }),
    ).rejects.toThrow('Source path must be an absolute path')
  })

  it('rejects a symlink that escapes the allowed roots', async () => {
    const { runner, probeMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const outsidePath = join(root, 'outside.mp4')
    const linkPath = join(downloadRoot, 'link.mp4')
    await writeFile(outsidePath, 'outside')
    await symlink(outsidePath, linkPath)

    await expect(
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath: linkPath }),
    ).rejects.toThrow('Source path is outside allowed media roots')

    expect(probeMock).not.toHaveBeenCalled()
  })

  it('marks the source FAILED when probing fails', async () => {
    const { runner, probeMock } = createRunner(makeProbe())
    probeMock.mockRejectedValue(new Error('ffprobe melted'))
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')

    await expect(service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })).rejects.toThrow(
      'ffprobe melted',
    )

    const call = lastUpsert(prisma)
    expect(call.update.state).toBe(MediaState.FAILED)
    expect(call.update.error).toContain('ffprobe melted')
    expect(call.update.hlsPath).toBeNull()
    expect(call.update.directPath).toBeNull()
  })

  it('marks the source FAILED and removes partial HLS output when ffmpeg fails', async () => {
    const { runner, runMock } = createRunner(makeProbe({ formatName: 'matroska,webm' }))
    runMock.mockRejectedValue(new Error('ffmpeg died'))
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    await expect(service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })).rejects.toThrow(
      'ffmpeg died',
    )

    await expect(access(join(mediaRoot, 'hls', ANIME_ID, EPISODE_ID))).rejects.toThrow()
    const call = lastUpsert(prisma)
    expect(call.update.state).toBe(MediaState.FAILED)
    expect(call.update.error).toContain('ffmpeg died')
  })

  it('extracts internal and external subtitles and defaults simplified internal', async () => {
    const probe = makeProbe({
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ index: 2, language: 'zh-Hans', title: '简体' }),
        subtitleStream({ index: 3, language: 'zh-Hant', title: '繁體' }),
      ],
    })
    const { runner, subtitleMock } = createRunner(probe)
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')
    await writeFile(join(downloadRoot, 'episode.zh-Hans.srt'), 'external subtitle')

    await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    const tracks = lastUpsert(prisma).update.subtitleTracks as Array<Record<string, unknown>>
    expect(tracks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: `subtitles/${ANIME_ID}/${EPISODE_ID}/internal-2.vtt`,
          language: 'zh-Hans',
          source: 'internal',
          default: true,
        }),
        expect.objectContaining({
          src: `subtitles/${ANIME_ID}/${EPISODE_ID}/internal-3.vtt`,
          language: 'zh-Hant',
          source: 'internal',
          default: false,
        }),
        expect.objectContaining({
          src: `subtitles/${ANIME_ID}/${EPISODE_ID}/external-0.vtt`,
          language: 'zh-Hans',
          source: 'external',
          default: false,
        }),
      ]),
    )
    expect(subtitleMock).toHaveBeenCalledTimes(3)
    await expect(
      access(join(mediaRoot, 'subtitles', ANIME_ID, EPISODE_ID, 'internal-2.vtt')),
    ).resolves.toBeUndefined()
  })

  it('extracts embedded PGS streams as validated .sup tracks', async () => {
    const probe = makeProbe({
      formatName: 'matroska,webm',
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({
          index: 3,
          codec: 'hdmv_pgs_subtitle',
          language: 'chi',
          title: '中文（简体）',
        }),
        subtitleStream({
          index: 4,
          codec: 'hdmv_pgs_subtitle',
          language: 'chi',
          title: '中文（繁體）',
        }),
      ],
    })
    const { runner, subtitleMock, probeMock } = createRunner(probe)
    subtitleMock.mockImplementation(async (args: string[]) => {
      const output = args[args.length - 1]
      if (!output || !output.endsWith('.sup')) throw new Error('missing pgs output path')
      await writeFile(output, 'PG')
    })
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    const result = await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(result.state).toBe(MediaState.READY)
    expect(subtitleMock).toHaveBeenCalledTimes(2)
    for (const [args] of subtitleMock.mock.calls) {
      expect(args).toEqual(expect.arrayContaining(['-map', expect.stringMatching(/^0:[34]$/)]))
      expect(args).toEqual(expect.arrayContaining(['-c:s', 'copy']))
    }
    expect(probeMock).toHaveBeenCalledWith(expect.stringMatching(/internal-3\.sup$/), {
      countPackets: true,
    })
    const tracks = lastUpsert(prisma).update.subtitleTracks as Array<Record<string, unknown>>
    expect(tracks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: `subtitles/${ANIME_ID}/${EPISODE_ID}/internal-3.sup`,
          label: '简体中文 · 内挂 · 中文（简体）',
          language: 'zh-Hans',
          source: 'internal',
          format: 'pgs',
          default: true,
        }),
        expect.objectContaining({
          src: `subtitles/${ANIME_ID}/${EPISODE_ID}/internal-4.sup`,
          label: '繁體中文 · 内挂 · 中文（繁體）',
          language: 'zh-Hant',
          source: 'internal',
          format: 'pgs',
          default: false,
        }),
      ]),
    )
    await expect(
      access(join(mediaRoot, 'subtitles', ANIME_ID, EPISODE_ID, 'internal-3.sup')),
    ).resolves.toBeUndefined()
  })

  it('marks the episode FAILED when PGS extraction fails and no usable subtitle remains', async () => {
    const probe = makeProbe({
      formatName: 'matroska,webm',
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ index: 3, codec: 'hdmv_pgs_subtitle', language: 'chi' }),
      ],
    })
    const { runner, subtitleMock, runMock } = createRunner(probe)
    subtitleMock.mockRejectedValue(new Error('PGS extraction failed'))
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    await expect(service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })).rejects.toThrow(
      /All internal subtitle tracks failed/,
    )

    expect(runMock).not.toHaveBeenCalled()
    expect(lastUpsert(prisma).update.state).toBe(MediaState.FAILED)
    expect(lastUpsert(prisma).update.error).toContain('PGS extraction failed')
  })

  it('marks the episode FAILED when PGS output validation finds no readable packets', async () => {
    const probe = makeProbe({
      formatName: 'matroska,webm',
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ index: 3, codec: 'hdmv_pgs_subtitle', language: 'chi' }),
      ],
    })
    const pgsProbe = makeProbe({
      streams: [
        subtitleStream({
          index: 0,
          codec: 'hdmv_pgs_subtitle',
          packetCount: 0,
        }),
      ],
    })
    const { runner, subtitleMock } = createRunner(probe, { pgsProbe })
    subtitleMock.mockImplementation(async (args: string[]) => {
      const output = args[args.length - 1]
      if (output) await writeFile(output, 'PG')
    })
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    await expect(service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })).rejects.toThrow(
      /no readable packets/,
    )
    expect(lastUpsert(prisma).update.state).toBe(MediaState.FAILED)
  })

  it('stays READY with a warning when one PGS track fails but another subtitle track succeeds', async () => {
    const probe = makeProbe({
      formatName: 'matroska,webm',
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ index: 2, codec: 'ass', language: 'zh-Hans', title: '简体' }),
        subtitleStream({
          index: 3,
          codec: 'hdmv_pgs_subtitle',
          language: 'zh-Hant',
          title: '繁體',
        }),
      ],
    })
    const pgsProbe = makeProbe({
      streams: [
        subtitleStream({
          index: 0,
          codec: 'hdmv_pgs_subtitle',
          packetCount: 0,
        }),
      ],
    })
    const { runner } = createRunner(probe, { pgsProbe })
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    const result = await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(result.state).toBe(MediaState.READY)
    const tracks = lastUpsert(prisma).update.subtitleTracks as Array<Record<string, unknown>>
    expect(tracks).toHaveLength(1)
    expect(tracks[0]).toMatchObject({
      src: `subtitles/${ANIME_ID}/${EPISODE_ID}/internal-2.vtt`,
      format: 'vtt',
    })
  })

  it('marks the episode FAILED when internal text subtitle extraction fails with no usable track', async () => {
    const probe = makeProbe({
      formatName: 'matroska,webm',
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ index: 2, codec: 'ass', language: 'zh-Hans' }),
      ],
    })
    const { runner, subtitleMock } = createRunner(probe)
    subtitleMock.mockRejectedValue(new Error('text subtitle extraction failed'))
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    await expect(service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })).rejects.toThrow(
      /All internal subtitle tracks failed/,
    )
    expect(lastUpsert(prisma).update.state).toBe(MediaState.FAILED)
  })

  it('ignores unsupported bitmap subtitle streams such as VobSub and stays READY without subtitles', async () => {
    const probe = makeProbe({
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ codec: 'dvd_subtitle', language: 'zh-Hans' }),
      ],
    })
    const { runner, subtitleMock } = createRunner(probe)
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')

    const result = await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(result.state).toBe(MediaState.READY)
    expect(subtitleMock).not.toHaveBeenCalled()
    expect(lastUpsert(prisma).update.subtitleTracks).toEqual([])
  })

  it('generates HLS and records READY with a relative hlsPath', async () => {
    const { runner, runMock } = createRunner(makeProbe())
    runMock.mockImplementation(async (args: string[]) => {
      const masterPath = args[args.length - 1]
      if (!masterPath) throw new Error('missing master path')
      await mkdir(dirname(masterPath), { recursive: true })
      await writeFile(masterPath, '#EXTM3U\n')
      await writeFile(join(dirname(masterPath), 'segment_00000.ts'), 'segment-bytes')
    })
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')

    const result = await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    const expectedPath = `hls/${ANIME_ID}/${EPISODE_ID}/master.m3u8`
    expect(result).toEqual({ state: 'READY', hlsPath: expectedPath })
    await expect(readFile(join(mediaRoot, expectedPath), 'utf8')).resolves.toContain('#EXTM3U')

    const [args] = runMock.mock.calls[0] ?? [[]]
    const realSource = await realpath(sourcePath)
    expect(args[args.indexOf('-i') + 1]).toBe(realSource)
    expect(args).toContain('-hls_time')
    expect(args[args.indexOf('-hls_time') + 1]).toBe('2')
    expect(args[args.indexOf('-hls_playlist_type') + 1]).toBe('vod')
    expect(args[args.indexOf('-af') + 1]).toBe('aresample=48000,asetpts=N/SR/TB')
    expect(args[args.indexOf('-ar') + 1]).toBe('48000')
    expect(args[args.indexOf('-ac') + 1]).toBe('2')
    expect(args[args.indexOf('-b:a') + 1]).toBe('128k')
    const masterPath = args[args.length - 1]
    expect(masterPath).toBeTruthy()
    const tempDir = dirname(masterPath as string)
    const realMediaRoot = await realpath(mediaRoot)
    expect(dirname(tempDir)).toBe(join(realMediaRoot, 'hls', ANIME_ID))
    expect(tempDir.startsWith(join(realMediaRoot, 'hls', ANIME_ID, '.'))).toBe(true)

    const call = lastUpsert(prisma)
    expect(call.update.state).toBe(MediaState.READY)
    expect(call.update.hlsPath).toBe(expectedPath)
    expect(call.update.directPath).toBeNull()
    expect(call.update.sizeBytes).toBeGreaterThan(0n)
    await expect(
      stat(join(mediaRoot, 'hls', ANIME_ID, EPISODE_ID, 'segment_00000.ts')),
    ).resolves.toBeTruthy()
  })

  it('preserves existing subtitle tracks when requested', async () => {
    const { runner, subtitleMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const existingTracks = [
      { src: `subtitles/${ANIME_ID}/${EPISODE_ID}/external-0.vtt`, language: 'zh-Hans' },
    ]
    prisma.mediaSource.findUnique.mockResolvedValue({ subtitleTracks: existingTracks })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')

    await service.transcodeEpisode({
      episodeId: EPISODE_ID,
      sourcePath,
      preserveSubtitleTracks: true,
    })

    expect(subtitleMock).not.toHaveBeenCalled()
    expect(lastUpsert(prisma).update.subtitleTracks).toEqual(existingTracks)
  })

  it('preserves previously published HLS and subtitles when a retry fails', async () => {
    const { runner, runMock } = createRunner(
      makeProbe({
        formatName: 'matroska,webm',
        streams: [videoStream(), audioStream(), subtitleStream()],
      }),
    )
    runMock.mockRejectedValue(new Error('retry failed'))
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })

    const priorDir = join(mediaRoot, 'hls', ANIME_ID, EPISODE_ID)
    await mkdir(priorDir, { recursive: true })
    await writeFile(join(priorDir, 'master.m3u8'), '#EXTM3U\n# previous\n')
    await writeFile(join(priorDir, 'segment_00000.ts'), 'previous-segment')
    const priorSubtitleDir = join(mediaRoot, 'subtitles', ANIME_ID, EPISODE_ID)
    await mkdir(priorSubtitleDir, { recursive: true })
    await writeFile(join(priorSubtitleDir, 'old.vtt'), 'WEBVTT\n')
    prisma.mediaSource.findUnique.mockResolvedValue({
      id: 'media-1',
      episodeId: EPISODE_ID,
      state: MediaState.READY,
      readyAt: new Date('2026-12-01T00:00:00.000Z'),
      hlsPath: `hls/${ANIME_ID}/${EPISODE_ID}/master.m3u8`,
      directPath: null,
    })

    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    await expect(service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })).rejects.toThrow(
      'retry failed',
    )

    await expect(readFile(join(priorDir, 'master.m3u8'), 'utf8')).resolves.toContain('previous')
    await expect(readFile(join(priorDir, 'segment_00000.ts'), 'utf8')).resolves.toBe(
      'previous-segment',
    )
    await expect(readFile(join(priorSubtitleDir, 'old.vtt'), 'utf8')).resolves.toBe('WEBVTT\n')
    expect(prisma.mediaSource.update).toHaveBeenCalledWith({
      where: { episodeId: EPISODE_ID },
      data: {
        state: MediaState.READY,
        error: expect.stringContaining('retry failed'),
      },
    })
    await expect(readdir(join(mediaRoot, 'hls', ANIME_ID))).resolves.toEqual([EPISODE_ID])
  })

  it('rejects an external subtitle symlink that escapes the download root', async () => {
    const { runner, subtitleMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')
    const secret = join(root, 'secret.srt')
    await writeFile(secret, 'SECRET')
    await symlink(secret, join(downloadRoot, 'episode.zh-Hans.srt'))

    await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(subtitleMock).not.toHaveBeenCalled()
    expect(lastUpsert(prisma).update.subtitleTracks).toEqual([])
  })

  it('copies a .vtt sidecar without invoking ffmpeg', async () => {
    const { runner, subtitleMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')
    await writeFile(
      join(downloadRoot, 'episode.zh-Hans.vtt'),
      'WEBVTT\n\n00:01.000 --> 00:02.000\nhi\n',
    )

    await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(subtitleMock).not.toHaveBeenCalled()
    const tracks = lastUpsert(prisma).update.subtitleTracks as Array<Record<string, unknown>>
    expect(tracks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'external', language: 'zh-Hans', format: 'vtt' }),
      ]),
    )
    await expect(
      readFile(join(mediaRoot, 'subtitles', ANIME_ID, EPISODE_ID, 'external-0.vtt'), 'utf8'),
    ).resolves.toContain('WEBVTT')
  })

  it('serializes concurrent transcode attempts for the same episode', async () => {
    const { runner, runMock } = createRunner(makeProbe({ formatName: 'matroska,webm' }))
    let active = 0
    let maxActive = 0
    runMock.mockImplementation(async (args: string[]) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 20))
        const masterPath = args[args.length - 1]
        if (!masterPath) throw new Error('missing master path')
        await writeFile(masterPath, '#EXTM3U\n')
      } finally {
        active -= 1
      }
    })
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    const [first, second] = await Promise.all([
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath }),
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath }),
    ])

    expect(maxActive).toBe(1)
    expect(first).toEqual({ state: 'READY', hlsPath: `hls/${ANIME_ID}/${EPISODE_ID}/master.m3u8` })
    expect(second).toEqual({ state: 'READY', hlsPath: `hls/${ANIME_ID}/${EPISODE_ID}/master.m3u8` })
    await expect(readdir(join(mediaRoot, 'hls', ANIME_ID))).resolves.toEqual([EPISODE_ID])
  })
})
