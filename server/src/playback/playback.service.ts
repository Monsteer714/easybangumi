import { Injectable, NotFoundException } from '@nestjs/common'
import path from 'node:path'
import { MediaState, type AnimeStatus } from '@prisma/client'
import { isEpisodeCompleted } from '../library/progress'
import { PrismaService } from '../prisma/prisma.service'
import {
  type PlaybackAnimeView,
  type PlaybackEpisodeView,
  type PlaybackProgressView,
  type PlaybackResponse,
  type SubtitleTrackView,
} from './dto'

const MAX_FAILURE_REASON_LENGTH = 300

interface MediaSourceRow {
  id: string
  state: MediaState
  hlsPath: string | null
  directPath: string | null
  posterPath: string | null
  subtitleTracks: unknown
  trickplayPath: string | null
  width: number | null
  height: number | null
  bitrateKbps: number | null
  error: string | null
}

interface EpisodeRow {
  id: string
  number: number
  title: string | null
  titleJa: string | null
  airDate: Date | null
  durationSec: number | null
  anime: {
    id: string
    slug: string
    titleCn: string
    titleJa: string
    titleRomaji: string | null
    coverPath: string | null
    year: number | null
    season: string | null
    status: AnimeStatus
    totalEpisodes: number | null
    airedEpisodes: number
  }
  mediaSource: MediaSourceRow | null
}

/**
 * Converts a stored media path into a URL served by the /media static mount.
 * Stored paths are relative to the media root. Returns null for absolute
 * filesystem paths, URLs, traversal, and other ambiguous input.
 */
export function toMediaUrl(stored: string | null | undefined): string | null {
  if (typeof stored !== 'string') return null
  const trimmed = stored.trim()
  if (!trimmed) return null
  if (/[\0?#]/.test(trimmed)) return null
  if (/%(?:2e|2f|5c|00)/i.test(trimmed)) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//')) return null

  let relative = trimmed.replace(/\\/g, '/')
  if (relative.startsWith('/')) {
    if (!relative.startsWith('/media/')) return null
    relative = relative.slice('/media/'.length)
  } else if (relative.startsWith('media/')) {
    relative = relative.slice('media/'.length)
  }
  if (!relative) return null

  const normalized = path.posix.normalize(relative)
  if (
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.startsWith('/')
  ) {
    return null
  }

  const segments = normalized.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return null
  }

  return `/media/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`
}

/** Keeps only the first line of a failure message so stack traces never reach clients. */
export function normalizeFailureReason(error: string | null | undefined): string | null {
  if (typeof error !== 'string') return null
  let firstLine = error.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (firstLine.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(firstLine)
      if (parsed !== null && typeof parsed === 'object') {
        const message = (parsed as Record<string, unknown>).message
        if (typeof message === 'string' && message.trim()) {
          firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? ''
        }
      }
    } catch {
      // Not JSON; sanitize the raw first line below.
    }
  }
  if (/^at\s/.test(firstLine)) return null
  const withoutTrace = firstLine.replace(/\s+at\s+.*$/, '').trim()
  if (!withoutTrace) return null
  return withoutTrace.slice(0, MAX_FAILURE_REASON_LENGTH)
}

export function normalizeSubtitleTracks(value: unknown): SubtitleTrackView[] {
  if (!Array.isArray(value)) return []

  const tracks: SubtitleTrackView[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const candidate = record.src ?? record.url ?? record.path ?? record.file
    if (typeof candidate !== 'string') continue

    const src = toMediaUrl(candidate)
    if (!src) continue

    const track: SubtitleTrackView = { src }
    if (typeof record.label === 'string' && record.label.trim()) track.label = record.label
    if (typeof record.language === 'string' && record.language.trim()) {
      track.language = record.language
    }
    if (typeof record.lang === 'string' && record.lang.trim()) track.lang = record.lang
    if (typeof record.default === 'boolean') track.default = record.default
    if (typeof record.forced === 'boolean') track.forced = record.forced
    if (typeof record.kind === 'string' && record.kind.trim()) track.kind = record.kind
    if (record.source === 'internal' || record.source === 'external') {
      track.source = record.source
    }
    if (typeof record.format === 'string' && record.format.trim()) {
      track.format = record.format
    }
    tracks.push(track)
  }
  return tracks
}

@Injectable()
export class PlaybackService {
  constructor(private readonly prisma: PrismaService) {}

  async byEpisodeId(userId: string, episodeId: string): Promise<PlaybackResponse> {
    const episode: EpisodeRow | null = await this.prisma.episode.findUnique({
      where: { id: episodeId },
      include: { anime: true, mediaSource: true },
    })
    if (!episode) throw new NotFoundException('Episode not found')
    return this.toResponse(userId, episode)
  }

  async byAnimeEpisode(userId: string, slug: string, number: number): Promise<PlaybackResponse> {
    const episode: EpisodeRow | null = await this.prisma.episode.findFirst({
      where: { number, anime: { slug } },
      include: { anime: true, mediaSource: true },
    })
    if (!episode) throw new NotFoundException('Episode not found')
    return this.toResponse(userId, episode)
  }

  private async toResponse(userId: string, episode: EpisodeRow): Promise<PlaybackResponse> {
    const source = episode.mediaSource
    if (!source) return { ready: false, reason: 'processing' }

    if (source.state === MediaState.FAILED) {
      return {
        ready: false,
        reason: 'failed',
        error: normalizeFailureReason(source.error),
      }
    }
    if (source.state !== MediaState.READY) {
      return { ready: false, reason: 'processing' }
    }

    const hlsUrl = toMediaUrl(source.hlsPath)
    const directUrl = toMediaUrl(source.directPath)
    if (!hlsUrl && !directUrl) {
      return {
        ready: false,
        reason: 'failed',
        error: 'Media source has no playable file.',
      }
    }

    const progressRow: PlaybackProgressView | null = await this.prisma.watchProgress.findUnique({
      where: { userId_episodeId: { userId, episodeId: episode.id } },
      select: { positionSec: true, durationSec: true, completed: true, updatedAt: true },
    })
    const progress = progressRow
      ? { ...progressRow, completed: isEpisodeCompleted(progressRow) }
      : null

    return {
      ready: true,
      episode: this.toEpisodeView(episode),
      anime: this.toAnimeView(episode.anime),
      mediaSource: {
        id: source.id,
        state: source.state,
        width: source.width,
        height: source.height,
        bitrateKbps: source.bitrateKbps,
        posterUrl: toMediaUrl(source.posterPath),
      },
      hlsUrl,
      directUrl,
      subtitles: normalizeSubtitleTracks(source.subtitleTracks),
      trickplayUrl: toMediaUrl(source.trickplayPath),
      durationSec: episode.durationSec,
      width: source.width,
      height: source.height,
      progress: progress ?? null,
    }
  }

  private toEpisodeView(episode: EpisodeRow): PlaybackEpisodeView {
    return {
      id: episode.id,
      number: episode.number,
      title: episode.title,
      titleJa: episode.titleJa,
      airDate: episode.airDate,
      durationSec: episode.durationSec,
    }
  }

  private toAnimeView(anime: EpisodeRow['anime']): PlaybackAnimeView {
    return {
      id: anime.id,
      slug: anime.slug,
      titleCn: anime.titleCn,
      titleJa: anime.titleJa,
      titleRomaji: anime.titleRomaji,
      coverPath: anime.coverPath,
      year: anime.year,
      season: anime.season,
      status: anime.status,
      totalEpisodes: anime.totalEpisodes,
      airedEpisodes: anime.airedEpisodes,
    }
  }
}
