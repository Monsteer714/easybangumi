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
import type { MediaProbe, ProbeStream } from './probe'
import {
  chooseMode,
  TranscodeService,
  type MediaProcessRunner,
  type PlaybackMode,
} from './transcode.service'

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
      update: vi.fn<(args: { where: { episodeId: string }; data: MediaWrite }) => Promise<unknown>>(),
    },
  }
}

function buildService(runner: MediaProcessRunner) {
  const prisma = createPrismaMock()
  const media = new MediaService(prisma as unknown as PrismaService)
  const service = new TranscodeService(prisma as unknown as PrismaService, media, runner)
  return { prisma, service }
}

function createRunner(probe: MediaProbe) {
  const probeMock =
    vi.fn<(filePath: string) => Promise<MediaProbe>>(async () => probe)
  const runMock =
    vi.fn<(args: string[], timeoutMs: number) => Promise<void>>(async () => undefined)
  const subtitleMock =
    vi.fn<(args: string[], timeoutMs: number) => Promise<void>>(async (args) => {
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

function expectMode(probe: MediaProbe, mode: PlaybackMode): void {
  expect(chooseMode(probe)).toBe(mode)
}

function lastUpsert(prisma: ReturnType<typeof createPrismaMock>): UpsertCall {
  const calls = prisma.mediaSource.upsert.mock.calls
  expect(calls.length).toBeGreaterThan(0)
  const last = calls[calls.length - 1]
  if (!last) throw new Error('missing mediaSource.upsert call')
  return last[0]
}

describe('chooseMode', () => {
  it('direct-plays H.264 8-bit with AAC in MP4', () => {
    expectMode(makeProbe(), 'direct')
  })

  it('transcodes non-MP4 containers', () => {
    expectMode(makeProbe({ formatName: 'matroska,webm' }), 'hls')
  })

  it('transcodes HEVC', () => {
    expectMode(makeProbe({ streams: [videoStream({ codec: 'hevc' }), audioStream()] }), 'hls')
  })

  it('transcodes 10-bit H.264', () => {
    expectMode(
      makeProbe({
        streams: [videoStream({ pixelFormat: 'yuv420p10le' }), audioStream()],
      }),
      'hls',
    )
  })

  it('transcodes non-AAC audio', () => {
    expectMode(
      makeProbe({ streams: [videoStream(), audioStream({ codec: 'opus' })] }),
      'hls',
    )
  })

  it('ignores attached cover art when choosing a mode', () => {
    expectMode(
      makeProbe({
        streams: [
          videoStream(),
          audioStream(),
          videoStream({ index: 2, codec: 'mjpeg', attachedPic: true }),
        ],
      }),
      'direct',
    )
  })

  it('transcodes when no video stream exists', () => {
    expectMode(makeProbe({ streams: [audioStream()] }), 'hls')
  })
})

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

    await expect(
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath }),
    ).rejects.toThrow('ffprobe melted')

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

    await expect(
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath }),
    ).rejects.toThrow('ffmpeg died')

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

  it('ignores bitmap subtitle streams', async () => {
    const probe = makeProbe({
      streams: [
        videoStream(),
        audioStream(),
        subtitleStream({ codec: 'hdmv_pgs_subtitle', language: 'zh-Hans' }),
      ],
    })
    const { runner, subtitleMock } = createRunner(probe)
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    await writeFile(sourcePath, 'source')

    await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(subtitleMock).not.toHaveBeenCalled()
    expect(lastUpsert(prisma).update.subtitleTracks).toEqual([])
  })

  it('copies a direct-play source into MEDIA_ROOT and records READY', async () => {
    const { runner, runMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mp4')
    const content = Buffer.from('direct-play bytes')
    await writeFile(sourcePath, content)

    const result = await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    const expectedPath = `originals/${ANIME_ID}/${EPISODE_ID}.mp4`
    expect(result).toEqual({ state: 'READY', directPath: expectedPath })
    const storedPath = join(mediaRoot, 'originals', ANIME_ID, `${EPISODE_ID}.mp4`)
    await expect(readFile(storedPath)).resolves.toEqual(content)
    expect(runMock).not.toHaveBeenCalled()

    const call = lastUpsert(prisma)
    expect(call.update.state).toBe(MediaState.READY)
    expect(call.update.hlsPath).toBeNull()
    expect(call.update.directPath).toBe(expectedPath)
    expect(call.update.width).toBe(1920)
    expect(call.update.height).toBe(1080)
    expect(call.update.sizeBytes).toBe(BigInt(content.length))
  })

  it('reuses a direct-play source already inside MEDIA_ROOT', async () => {
    const { runner, runMock } = createRunner(makeProbe())
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(mediaRoot, 'imports', 'episode.mp4')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, 'source')

    const result = await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(result).toEqual({ state: 'READY', directPath: 'imports/episode.mp4' })
    expect(runMock).not.toHaveBeenCalled()
    expect(lastUpsert(prisma).update.directPath).toBe('imports/episode.mp4')
  })

  it('generates HLS and records READY with a relative hlsPath', async () => {
    const { runner, runMock } = createRunner(makeProbe({ formatName: 'matroska,webm' }))
    runMock.mockImplementation(async (args: string[]) => {
      const masterPath = args[args.length - 1]
      if (!masterPath) throw new Error('missing master path')
      await mkdir(dirname(masterPath), { recursive: true })
      await writeFile(masterPath, '#EXTM3U\n')
      await writeFile(join(dirname(masterPath), 'segment_00000.ts'), 'segment-bytes')
    })
    const { prisma, service } = buildService(runner)
    prisma.episode.findUnique.mockResolvedValue({ id: EPISODE_ID, animeId: ANIME_ID })
    const sourcePath = join(downloadRoot, 'episode.mkv')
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
    await expect(stat(join(mediaRoot, 'hls', ANIME_ID, EPISODE_ID, 'segment_00000.ts'))).resolves.toBeTruthy()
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
      hlsPath: `hls/${ANIME_ID}/${EPISODE_ID}/master.m3u8`,
      directPath: null,
    })

    const sourcePath = join(downloadRoot, 'episode.mkv')
    await writeFile(sourcePath, 'source')

    await expect(
      service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath }),
    ).rejects.toThrow('retry failed')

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
    await writeFile(join(downloadRoot, 'episode.zh-Hans.vtt'), 'WEBVTT\n\n00:01.000 --> 00:02.000\nhi\n')

    await service.transcodeEpisode({ episodeId: EPISODE_ID, sourcePath })

    expect(subtitleMock).not.toHaveBeenCalled()
    const tracks = lastUpsert(prisma).update.subtitleTracks as Array<Record<string, unknown>>
    expect(tracks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'external', language: 'zh-Hans', format: 'vtt' }),
      ]),
    )
    await expect(
      readFile(
        join(mediaRoot, 'subtitles', ANIME_ID, EPISODE_ID, 'external-0.vtt'),
        'utf8',
      ),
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
