import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path'
import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { env } from '../common/env'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService } from './media.service'
import { probeMedia, type MediaProbe, type ProbeStream } from './probe'
import {
  applyDefaultSubtitle,
  externalSubtitleFiles,
  externalSubtitleLanguage,
  isBitmapSubtitleCodec,
  isTextSubtitleCodec,
  normalizeSubtitleLanguage,
  subtitleLabel,
  type SubtitleTrack,
} from './subtitles'

const TRANSCODE_TIMEOUT_MS = 2 * 60 * 60 * 1_000
const SUBTITLE_TIMEOUT_MS = 60_000
const SUBTITLE_BUDGET_MS = 3 * 60_000
const SUBTITLE_MAX_EXTERNAL_BYTES = 20 * 1024 * 1024
const MAX_SUBTITLE_TRACKS = 8
const STDERR_LIMIT = 8_192
const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/
const SAFE_EXTENSION = /^\.[a-z0-9]{1,8}$/

export type PlaybackMode = 'direct' | 'hls'

export interface TranscodeEpisodeInput {
  episodeId: string
  sourcePath: string
}

export interface TranscodeResult {
  state: 'READY'
  hlsPath?: string
  directPath?: string
}

export interface MediaProcessRunner {
  probe(filePath: string): Promise<MediaProbe>
  runFfmpeg(args: string[], timeoutMs: number): Promise<void>
  runSubtitleExtraction(args: string[], timeoutMs: number): Promise<void>
}

export const MEDIA_PROCESS_RUNNER = Symbol('MEDIA_PROCESS_RUNNER')

function isEightBitPixelFormat(pixelFormat: string | null): boolean {
  if (!pixelFormat) return false
  const normalized = pixelFormat.toLowerCase()
  if (/(?:10|12|14|16)(?:le|be)?$/.test(normalized)) return false
  return !/(?:p010|p012|p016)/.test(normalized)
}

function videoStreams(probe: MediaProbe): ProbeStream[] {
  return probe.streams.filter((stream) => stream.type === 'video' && !stream.attachedPic)
}

export function chooseMode(probe: MediaProbe): PlaybackMode {
  const containers = probe.formatName
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  if (!containers.includes('mp4')) return 'hls'

  const videos = videoStreams(probe)
  if (videos.length === 0) return 'hls'
  const directVideo = videos.every(
    (stream) => stream.codec === 'h264' && isEightBitPixelFormat(stream.pixelFormat),
  )
  if (!directVideo) return 'hls'

  const audios = probe.streams.filter((stream) => stream.type === 'audio')
  return audios.every((stream) => stream.codec === 'aac') ? 'direct' : 'hls'
}

function primaryVideo(probe: MediaProbe): ProbeStream | undefined {
  return videoStreams(probe)[0]
}

function mediaMetadata(probe: MediaProbe): {
  width: number | null
  height: number | null
  bitrateKbps: number | null
} {
  const video = primaryVideo(probe)
  return {
    width: video?.width ?? null,
    height: video?.height ?? null,
    bitrateKbps: probe.bitrateKbps ?? video?.bitrateKbps ?? null,
  }
}

function ensureSafeSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new BadRequestException(`Invalid ${label}`)
  return value
}

function toPosixPath(value: string): string {
  return value.split(sep).join(posix.sep)
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

async function canonicalRoot(root: string): Promise<string> {
  const resolved = resolve(root)
  try {
    return await realpath(resolved)
  } catch {
    return resolved
  }
}

interface AllowedRoots {
  mediaRoot: string
  roots: string[]
}

interface PreparedSubtitles {
  tracks: SubtitleTrack[]
  tempDir: string | null
  targetDir: string | null
}

function emptyPreparedSubtitles(): PreparedSubtitles {
  return { tracks: [], tempDir: null, targetDir: null }
}

async function allowedRoots(): Promise<AllowedRoots> {
  const mediaRoot = await canonicalRoot(env.MEDIA_ROOT)
  const downloadRoot = await canonicalRoot(process.env.DOWNLOAD_ROOT ?? '/downloads')
  return {
    mediaRoot,
    roots: mediaRoot === downloadRoot ? [mediaRoot] : [mediaRoot, downloadRoot],
  }
}

async function resolveSourcePath(sourcePath: string, roots: AllowedRoots): Promise<string> {
  if (!isAbsolute(sourcePath) || sourcePath.includes('\0')) {
    throw new BadRequestException('Source path must be an absolute path')
  }
  let realSource: string
  try {
    realSource = await realpath(sourcePath)
  } catch {
    throw new BadRequestException('Source file does not exist')
  }
  const sourceStat = await stat(realSource)
  if (!sourceStat.isFile()) throw new BadRequestException('Source path must be a file')
  if (!roots.roots.some((root) => isInside(root, realSource))) {
    throw new BadRequestException('Source path is outside allowed media roots')
  }
  return realSource
}

function sourceExtension(sourcePath: string): string {
  const extension = extname(sourcePath).toLowerCase()
  return SAFE_EXTENSION.test(extension) ? extension : '.mp4'
}

function buildHlsArgs(sourcePath: string, outputDir: string, masterPath: string): string[] {
  return [
    '-y',
    '-i',
    sourcePath,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-hls_time',
    '2',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_filename',
    join(outputDir, 'segment_%05d.ts'),
    '-f',
    'hls',
    masterPath,
  ]
}

async function directorySize(directory: string): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true })
  let total = 0
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const fileStat = await stat(join(directory, entry.name))
    total += fileStat.size
  }
  return total
}

async function removeQuietly(target: string): Promise<void> {
  try {
    await rm(target, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup; the original failure is more useful.
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/**
 * Swaps a fully written temp directory into place. The previous directory is
 * moved aside first so a failed rename can restore it instead of leaving the
 * episode without playable output.
 */
async function publishDirectory(tempDir: string, finalDir: string): Promise<void> {
  const backupDir = `${finalDir}.previous-${randomUUID()}`
  let hasBackup = false
  let published = false

  try {
    if (await pathExists(finalDir)) {
      await rename(finalDir, backupDir)
      hasBackup = true
    }
    await rename(tempDir, finalDir)
    published = true
  } catch (error) {
    if (hasBackup && !published) {
      await rename(backupDir, finalDir).catch(() => undefined)
    }
    throw error
  } finally {
    if (published && hasBackup) await removeQuietly(backupDir)
  }
}

export function runProcess(command: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let settled = false
    let timer: ReturnType<typeof setTimeout>

    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) rejectPromise(error)
      else resolvePromise()
    }

    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // The process may already have exited.
      }
      finish(new Error(`${command} timed out after ${Math.round(timeoutMs / 1_000)}s`))
    }, timeoutMs)

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_LIMIT)
    })
    child.on('error', (error) => {
      finish(error)
    })
    child.on('close', (code) => {
      if (settled) return
      if (code === 0) {
        finish()
        return
      }
      const detail = stderr.trim()
      finish(new Error(`${command} exited with code ${code ?? 'null'}${detail ? `: ${detail}` : ''}`))
    })
  })
}

@Injectable()
export class FfmpegRunner implements MediaProcessRunner {
  probe(filePath: string): Promise<MediaProbe> {
    return probeMedia(filePath, { ffprobePath: env.FFPROBE_PATH })
  }

  runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
    return runProcess(env.FFMPEG_PATH, args, timeoutMs)
  }

  runSubtitleExtraction(args: string[], timeoutMs: number): Promise<void> {
    return runProcess(env.FFMPEG_PATH, args, timeoutMs)
  }
}

@Injectable()
export class TranscodeService {
  private readonly logger = new Logger(TranscodeService.name)
  private readonly episodeLocks = new Map<string, Promise<void>>()

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    @Inject(MEDIA_PROCESS_RUNNER) private readonly runner: MediaProcessRunner,
  ) {}

  transcodeEpisode(input: TranscodeEpisodeInput): Promise<TranscodeResult> {
    return this.withEpisodeLock(input.episodeId, () => this.transcodeLocked(input))
  }

  /**
   * Serializes transcode attempts for one episode inside the worker process.
   * The transcode queue may legitimately contain two tasks for one episode
   * (different releases); only one may touch the published output at a time.
   */
  private async withEpisodeLock<T>(episodeId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.episodeLocks.get(episodeId) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(work)
    const tail = current.then(
      () => undefined,
      () => undefined,
    )
    this.episodeLocks.set(episodeId, tail)
    try {
      return await current
    } finally {
      if (this.episodeLocks.get(episodeId) === tail) {
        this.episodeLocks.delete(episodeId)
      }
    }
  }

  private async transcodeLocked(input: TranscodeEpisodeInput): Promise<TranscodeResult> {
    const episode = await this.prisma.episode.findUnique({
      where: { id: input.episodeId },
      select: { id: true, animeId: true },
    })
    if (!episode) throw new NotFoundException(`Episode ${input.episodeId} not found`)

    const animeId = ensureSafeSegment(episode.animeId, 'anime id')
    const episodeId = ensureSafeSegment(episode.id, 'episode id')
    const roots = await allowedRoots()
    const sourcePath = await resolveSourcePath(input.sourcePath, roots)

    await this.media.markProcessing(episodeId)

    let outputDir: string | null = null
    let copiedFile: string | null = null
    let preparedSubtitles = emptyPreparedSubtitles()
    try {
      const probe = await this.runner.probe(sourcePath)
      const mode = chooseMode(probe)
      const metadata = mediaMetadata(probe)
      preparedSubtitles = await this.prepareSubtitles(
        sourcePath,
        probe,
        animeId,
        episodeId,
        roots,
      )

      if (mode === 'direct') {
        if (isInside(roots.mediaRoot, sourcePath)) {
          const directPath = toPosixPath(relative(roots.mediaRoot, sourcePath))
          const fileStat = await stat(sourcePath)
          await this.publishSubtitles(preparedSubtitles)
          await this.media.markReady(episodeId, {
            hlsPath: null,
            directPath,
            ...metadata,
            sizeBytes: BigInt(fileStat.size),
            subtitleTracks: preparedSubtitles.tracks as unknown as Prisma.InputJsonValue,
          })
          return { state: 'READY', directPath }
        }

        const originalsDir = join(roots.mediaRoot, 'originals', animeId)
        const extension = sourceExtension(sourcePath)
        const destination = join(originalsDir, `${episodeId}${extension}`)
        await mkdir(originalsDir, { recursive: true })

        // Copy beside the destination and rename atomically, so a failed
        // retry never removes the previous playable file.
        const tempPath = join(originalsDir, `.${episodeId}-${randomUUID()}${extension}`)
        copiedFile = tempPath
        await copyFile(sourcePath, tempPath)
        const fileStat = await stat(tempPath)
        await rename(tempPath, destination)
        copiedFile = null

        const directPath = toPosixPath(relative(roots.mediaRoot, destination))
        await this.publishSubtitles(preparedSubtitles)
        await this.media.markReady(episodeId, {
          hlsPath: null,
          directPath,
          ...metadata,
          sizeBytes: BigInt(fileStat.size),
          subtitleTracks: preparedSubtitles.tracks as unknown as Prisma.InputJsonValue,
        })
        return { state: 'READY', directPath }
      }

      const hlsRoot = join(roots.mediaRoot, 'hls', animeId)
      await mkdir(hlsRoot, { recursive: true })
      outputDir = await mkdtemp(join(hlsRoot, `.${episodeId}-`))
      // mkdtemp creates 0700 directories; publish must stay readable by the
      // static file server that may run as a different user.
      await chmod(outputDir, 0o755)
      const masterPath = join(outputDir, 'master.m3u8')
      await this.runner.runFfmpeg(buildHlsArgs(sourcePath, outputDir, masterPath), TRANSCODE_TIMEOUT_MS)
      await access(masterPath)
      const sizeBytes = await directorySize(outputDir)
      await publishDirectory(outputDir, join(hlsRoot, episodeId))
      outputDir = null

      const hlsPath = posix.join('hls', animeId, episodeId, 'master.m3u8')
      await this.publishSubtitles(preparedSubtitles)
      await this.media.markReady(episodeId, {
        hlsPath,
        directPath: null,
        ...metadata,
        sizeBytes: BigInt(sizeBytes),
        subtitleTracks: preparedSubtitles.tracks as unknown as Prisma.InputJsonValue,
      })
      return { state: 'READY', hlsPath }
    } catch (error) {
      if (outputDir) await removeQuietly(outputDir)
      if (copiedFile) await removeQuietly(copiedFile)
      if (preparedSubtitles.tempDir) await removeQuietly(preparedSubtitles.tempDir)
      try {
        await this.media.markFailed(episodeId, error)
      } catch (markError) {
        const detail = markError instanceof Error ? markError.message : String(markError)
        this.logger.error(`Failed to mark episode ${episodeId} as FAILED: ${detail}`)
      }
      throw error
    }
  }

  private async prepareSubtitles(
    sourcePath: string,
    probe: MediaProbe,
    animeId: string,
    episodeId: string,
    roots: AllowedRoots,
  ): Promise<PreparedSubtitles> {
    const startedAt = Date.now()
    const streams = probe.streams.filter((stream) => stream.type === 'subtitle')
    const internal = streams
      .filter((stream) => isTextSubtitleCodec(stream.codec))
      .slice(0, MAX_SUBTITLE_TRACKS)
    const bitmap = streams.filter((stream) => isBitmapSubtitleCodec(stream.codec))
    if (bitmap.length > 0) {
      this.logger.warn(
        `Ignoring ${bitmap.length} bitmap subtitle stream(s) for episode ${episodeId}`,
      )
    }

    const sourceDir = dirname(sourcePath)
    const baseStem = basename(sourcePath, extname(sourcePath))
    let files: string[] = []
    try {
      files = await readdir(sourceDir)
    } catch {
      // External subtitles are optional; a missing directory is handled below.
    }
    const external = externalSubtitleFiles(baseStem, files).slice(0, MAX_SUBTITLE_TRACKS)

    if (internal.length === 0 && external.length === 0) return emptyPreparedSubtitles()

    const subtitleRoot = join(roots.mediaRoot, 'subtitles', animeId)
    await mkdir(subtitleRoot, { recursive: true })
    const outputDir = await mkdtemp(join(subtitleRoot, `.${episodeId}-`))
    await chmod(outputDir, 0o755)
    const tracks: SubtitleTrack[] = []

    try {
      for (const stream of internal) {
        if (Date.now() - startedAt > SUBTITLE_BUDGET_MS) {
          this.logger.warn(`Subtitle extraction budget exhausted for episode ${episodeId}`)
          break
        }
        const name = `internal-${stream.index}.vtt`
        const output = join(outputDir, name)
        try {
          await this.runner.runSubtitleExtraction(
            [
              '-y',
              '-i',
              sourcePath,
              '-map',
              `0:${stream.index}`,
              '-c:s',
              'webvtt',
              '-f',
              'webvtt',
              output,
            ],
            SUBTITLE_TIMEOUT_MS,
          )
          await access(output)
          const language = normalizeSubtitleLanguage(stream.language, stream.title)
          tracks.push({
            src: posix.join('subtitles', animeId, episodeId, name),
            label: subtitleLabel(language, 'internal', stream.title),
            language,
            default: false,
            forced: stream.forced === true,
            kind: 'subtitles',
            source: 'internal',
            format: 'vtt',
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.logger.warn(
            `Subtitle stream ${stream.index} extraction failed for episode ${episodeId}: ${message}`,
          )
        }
      }

      let externalIndex = 0
      for (const file of external) {
        if (Date.now() - startedAt > SUBTITLE_BUDGET_MS) {
          this.logger.warn(`Subtitle extraction budget exhausted for episode ${episodeId}`)
          break
        }
        const sidecarPath = join(sourceDir, file.name)
        const source = await realpath(sidecarPath).catch(() => null)
        if (!source || !roots.roots.some((root) => isInside(root, source))) {
          this.logger.warn(
            `Skipping external subtitle outside allowed roots for episode ${episodeId}: ${file.name}`,
          )
          continue
        }
        const name = `external-${externalIndex}.vtt`
        externalIndex += 1
        const output = join(outputDir, name)
        try {
          const fileStat = await stat(source)
          if (fileStat.size <= 0 || fileStat.size > SUBTITLE_MAX_EXTERNAL_BYTES) continue
          if (extname(file.name).toLowerCase() === '.vtt') {
            await copyFile(source, output)
          } else {
            await this.runner.runSubtitleExtraction(
              ['-y', '-i', source, '-c:s', 'webvtt', '-f', 'webvtt', output],
              SUBTITLE_TIMEOUT_MS,
            )
          }
          await access(output)
          const language = externalSubtitleLanguage(file.token)
          tracks.push({
            src: posix.join('subtitles', animeId, episodeId, name),
            label: subtitleLabel(language, 'external', file.token),
            language,
            default: false,
            forced: file.forced,
            kind: 'subtitles',
            source: 'external',
            format: 'vtt',
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.logger.warn(
            `External subtitle ${file.name} failed for episode ${episodeId}: ${message}`,
          )
        }
      }

      if (tracks.length === 0) {
        await removeQuietly(outputDir)
        return emptyPreparedSubtitles()
      }
      return {
        tracks: applyDefaultSubtitle(tracks),
        tempDir: outputDir,
        targetDir: join(subtitleRoot, episodeId),
      }
    } catch (error) {
      await removeQuietly(outputDir)
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`Subtitle extraction failed for episode ${episodeId}: ${message}`)
      return emptyPreparedSubtitles()
    }
  }

  private async publishSubtitles(prepared: PreparedSubtitles): Promise<void> {
    if (!prepared.tempDir || !prepared.targetDir) return
    const tempDir = prepared.tempDir
    try {
      await publishDirectory(tempDir, prepared.targetDir)
      prepared.tempDir = null
    } catch (error) {
      await removeQuietly(tempDir)
      prepared.tempDir = null
      throw error
    }
  }
}
