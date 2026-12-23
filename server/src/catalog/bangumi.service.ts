import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { AnimeStatus, Prisma } from '@prisma/client'
import { env } from '../common/env'
import { PrismaService } from '../prisma/prisma.service'
import type { BangumiEpisode, BangumiSubject } from '../bangumi/bangumi.client'
import { BangumiClient } from '../bangumi/bangumi.client'
import { normalizeBannerJpeg, normalizeCoverJpeg } from './cover-image'

const COVER_MAX_BYTES = 10 * 1024 * 1024
const COVER_TIMEOUT_MS = 15_000
const MAX_AIRING_SYNC = 200

interface AnimeMapping {
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  synopsis: string | null
  year: number | null
  season: string | null
  status: AnimeStatus
  weekday: number | null
  airTime: string | null
  totalEpisodes: number | null
  airedEpisodes: number
  studio: string | null
  source: string
  rating: number | null
  rank: number | null
  votes: number | null
  tags: Prisma.InputJsonValue
  genres: string[]
  coverPath?: string
  bannerCoverPath?: string
}

interface EpisodeMapping {
  number: number
  sort: number | null
  title: string
  titleJa: string | null
  airDate: Date | null
  durationSec: number | null
}

interface SubjectMapping {
  anime: AnimeMapping
  episodes: EpisodeMapping[]
}

export interface SyncSubjectResult {
  animeId: string
  slug: string
  episodeCount: number
  coverDownloaded: boolean
}

export interface UpdateAiringsResult {
  synced: number
  failed: number
}

export type CoverProcessor = (input: Buffer) => Promise<Buffer>

export interface BangumiServiceOptions {
  mediaRoot?: string
  fetchImpl?: typeof fetch
  now?: () => Date
  coverTimeoutMs?: number
  coverProcessor?: CoverProcessor
  bannerCoverProcessor?: CoverProcessor
}

interface DownloadedCovers {
  coverPath: string | null
  bannerCoverPath: string | null
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return (
    value
      // eslint-disable-next-line no-control-regex -- Strips C0 control characters except tab, LF, and CR from catalog text.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function sanitizeSynopsis(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    // eslint-disable-next-line no-control-regex -- Strips C0 control characters except tab, LF, and CR from synopsis text.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.length === 0 ? null : text.slice(0, 8_000)
}

function parseDateOnly(value: unknown): Date | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return date
}

function parseDuration(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const seconds = Math.trunc(value)
    return seconds > 0 && seconds <= 86_400 ? seconds : null
  }
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3] ?? 0)
  if (minutes > 59 || seconds > 59) return null
  const total = hours * 3_600 + minutes * 60 + seconds
  return total > 0 && total <= 86_400 ? total : null
}

function toPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

function normalizeInfoboxValue(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'number') return [String(value)]
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      result.push(item)
    } else if (typeof item === 'number') {
      result.push(String(item))
    } else if (typeof item === 'object' && item !== null) {
      const v = (item as { v?: unknown; k?: unknown }).v
      if (typeof v === 'string') result.push(v)
    }
  }
  return result
}

function infoboxValues(subject: BangumiSubject, keys: string[]): string[] {
  const entries = subject.infobox ?? []
  const values: string[] = []
  for (const entry of entries) {
    if (!keys.includes(entry.key)) continue
    values.push(...normalizeInfoboxValue(entry.value))
  }
  return values.map((value) => cleanText(value)).filter((value) => value.length > 0)
}

function weekdayFromInfobox(subject: BangumiSubject): number | null {
  const raw = infoboxValues(subject, ['放送星期', '放送曜日', '曜日']).join(' ')
  if (raw.length > 0) {
    const table: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      日: 7,
      天: 7,
      月: 1,
      火: 2,
      水: 3,
      木: 4,
      金: 5,
      土: 6,
    }
    const hit = raw.match(/[一二三四五六日天月火水木金土]/)
    if (hit) return table[hit[0]] ?? null
    const numeric = raw.match(/\b([1-7])\b/)
    if (numeric) return Number(numeric[1])
  }

  const firstDate = (subject.date ? parseDateOnly(subject.date) : null) ?? null
  if (firstDate) {
    const day = firstDate.getUTCDay()
    return day === 0 ? 7 : day
  }
  return null
}

function airTimeFromInfobox(subject: BangumiSubject): string | null {
  const raw = infoboxValues(subject, ['放送时间', '放送時間', '更新时间', '更新時間']).join(' ')
  const match = raw.match(/(\d{1,2})[:：](\d{2})/)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 29 || minute > 59) return null
  const normalizedHour = hour % 24
  return `${String(normalizedHour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function studioFromInfobox(subject: BangumiSubject): string | null {
  const values = [
    ...infoboxValues(subject, ['动画制作', '動画制作']),
    ...infoboxValues(subject, ['製作', '制作']),
  ]
  const unique = [...new Set(values)]
  return unique.length === 0 ? null : unique.join(' / ').slice(0, 200)
}

function sourceFromSubject(subject: BangumiSubject): string {
  const tags = (subject.tags ?? []).map((tag) => cleanText(tag.name))
  if (tags.some((tag) => tag.includes('原创') || tag.includes('オリジナル'))) return '原创'
  if (tags.some((tag) => tag.includes('轻小说') || tag.includes('ライトノベル'))) {
    return '轻小说改'
  }
  if (tags.some((tag) => tag.includes('游戏改') || tag.includes('ゲーム'))) return '游戏改'
  if (tags.some((tag) => tag.includes('漫画改') || tag.includes('漫改') || tag === '漫画')) {
    return '漫画改'
  }

  const original = infoboxValues(subject, ['原作']).join(' ')
  if (/原创|オリジナル/.test(original)) return '原创'
  if (/小説|小说|ライトノベル/.test(original)) return '轻小说改'
  if (/ゲーム|游戏/.test(original)) return '游戏改'
  if (/漫画|コミック/.test(original)) return '漫画改'
  return '其他'
}

function seasonFromDate(date: Date | null): string | null {
  if (!date) return null
  const month = date.getUTCMonth() + 1
  if (month <= 3) return '冬'
  if (month <= 6) return '春'
  if (month <= 9) return '夏'
  return '秋'
}

function romajiFromSubject(subject: BangumiSubject): string | null {
  const aliases = infoboxValues(subject, ['别名', '別名', '英文名', '罗马音', 'ローマ字'])
  for (const alias of aliases) {
    if (/[A-Za-z]/.test(alias) && /^[\x20-\x7E]+$/.test(alias)) return alias.slice(0, 200)
  }
  const name = cleanText(subject.name)
  return /[A-Za-z]/.test(name) && /^[\x20-\x7E]+$/.test(name) ? name.slice(0, 200) : null
}

function episodeNumber(episode: BangumiEpisode): number | null {
  const raw =
    typeof episode.ep === 'number' && Number.isFinite(episode.ep)
      ? episode.ep
      : typeof episode.sort === 'number' && Number.isFinite(episode.sort)
        ? episode.sort
        : null
  if (raw === null || raw <= 0) return null
  return raw
}

function mapSubject(
  bangumiId: number,
  subject: BangumiSubject,
  episodes: BangumiEpisode[],
  now: Date,
): SubjectMapping {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const subjectDate = parseDateOnly(subject.date)

  const mappedEpisodes: EpisodeMapping[] = []
  const seenNumbers = new Set<number>()
  for (const episode of episodes) {
    if (episode.type !== undefined && episode.type !== 0) continue
    const number = episodeNumber(episode)
    if (number === null || seenNumbers.has(number)) continue
    seenNumbers.add(number)

    const airDate = parseDateOnly(episode.airdate)
    const title =
      cleanText(episode.name_cn) ||
      cleanText(episode.name) ||
      `第 ${Number.isInteger(number) ? number : number.toFixed(1)} 话`
    mappedEpisodes.push({
      number,
      sort:
        typeof episode.sort === 'number' && Number.isInteger(episode.sort) ? episode.sort : null,
      title,
      titleJa: cleanText(episode.name) || null,
      airDate,
      durationSec: parseDuration(episode.duration),
    })
  }
  mappedEpisodes.sort((left, right) => left.number - right.number)

  const datedEpisodes = mappedEpisodes.filter(
    (episode): episode is EpisodeMapping & { airDate: Date } => episode.airDate !== null,
  )
  const airedFromDates = datedEpisodes.filter((episode) => episode.airDate <= today).length
  const hasFutureEpisode = datedEpisodes.some((episode) => episode.airDate > today)

  // `eps` is the episode count of this subject (season/cour). Bangumi's
  // `total_episodes` can count the whole franchise (for example 27 for a
  // 13-episode first cour), so it must not size a season-scoped catalog row.
  const declaredTotal = toPositiveInt(subject.eps) ?? toPositiveInt(subject.total_episodes) ?? null
  const totalEpisodes =
    declaredTotal === null
      ? mappedEpisodes.length > 0
        ? mappedEpisodes.length
        : null
      : Math.max(declaredTotal, mappedEpisodes.length)

  let status: AnimeStatus
  if (subjectDate && subjectDate > today) {
    status = AnimeStatus.UPCOMING
  } else if (hasFutureEpisode) {
    status = AnimeStatus.AIRING
  } else if (
    subjectDate &&
    totalEpisodes !== null &&
    airedFromDates < totalEpisodes &&
    today.getTime() - subjectDate.getTime() <= 180 * 86_400_000
  ) {
    status = AnimeStatus.AIRING
  } else {
    status = AnimeStatus.FINISHED
  }

  const airedEpisodes =
    datedEpisodes.length > 0
      ? Math.min(airedFromDates, totalEpisodes ?? airedFromDates)
      : status === AnimeStatus.FINISHED
        ? Math.min(mappedEpisodes.length, totalEpisodes ?? mappedEpisodes.length)
        : 0

  const tagNames = (subject.tags ?? [])
    .map((tag) => cleanText(tag.name))
    .filter((name) => name.length > 0)
  const genres = [...new Set(tagNames)].slice(0, 20)
  const tagsJson: Prisma.InputJsonValue = (subject.tags ?? [])
    .filter((tag) => cleanText(tag.name).length > 0)
    .slice(0, 50)
    .map((tag) => ({ name: cleanText(tag.name), count: Math.max(0, tag.count) }))

  const titleJa = cleanText(subject.name) || cleanText(subject.name_cn) || `Bangumi ${bangumiId}`
  const titleCn = cleanText(subject.name_cn) || titleJa

  const ratingScore =
    typeof subject.rating?.score === 'number' && subject.rating.score > 0
      ? subject.rating.score
      : null
  const ratingRank =
    typeof subject.rating?.rank === 'number' && subject.rating.rank > 0 ? subject.rating.rank : null
  const ratingVotes =
    typeof subject.rating?.total === 'number' && subject.rating.total >= 0
      ? subject.rating.total
      : null

  return {
    anime: {
      slug: `bgm-${bangumiId}`,
      titleCn,
      titleJa,
      titleRomaji: romajiFromSubject(subject),
      synopsis: sanitizeSynopsis(subject.summary),
      year: subjectDate ? subjectDate.getUTCFullYear() : null,
      season: seasonFromDate(subjectDate),
      status,
      weekday: weekdayFromInfobox(subject),
      airTime: airTimeFromInfobox(subject),
      totalEpisodes,
      airedEpisodes,
      studio: studioFromInfobox(subject),
      source: sourceFromSubject(subject),
      rating: ratingScore,
      rank: ratingRank,
      votes: ratingVotes,
      tags: tagsJson,
      genres,
    },
    episodes: mappedEpisodes,
  }
}

function isAllowedCoverUrl(raw: string): URL | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  if (url.port && url.port !== '80' && url.port !== '443') return null
  const host = url.hostname.toLowerCase()
  if (host !== 'bgm.tv' && !host.endsWith('.bgm.tv')) return null
  return url
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

function safeCoverStem(stem: string, fallback: string): string {
  return /^[A-Za-z0-9._-]+$/.test(stem) && !stem.includes('..') ? stem : fallback
}

@Injectable()
export class BangumiService {
  private readonly logger = new Logger(BangumiService.name)
  private readonly mediaRoot: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date
  private readonly coverTimeoutMs: number
  private readonly coverProcessor: CoverProcessor
  private readonly bannerCoverProcessor: CoverProcessor

  constructor(
    private readonly prisma: PrismaService,
    private readonly bangumi: BangumiClient,
    @Optional() options?: BangumiServiceOptions,
  ) {
    this.mediaRoot = path.resolve(options?.mediaRoot ?? env.MEDIA_ROOT)
    this.fetchImpl = options?.fetchImpl ?? fetch
    this.now = options?.now ?? (() => new Date())
    this.coverTimeoutMs = Math.max(1, Math.trunc(options?.coverTimeoutMs ?? COVER_TIMEOUT_MS))
    this.coverProcessor =
      options?.coverProcessor ??
      ((buffer) => normalizeCoverJpeg(buffer, { ffmpegPath: env.FFMPEG_PATH }))
    this.bannerCoverProcessor =
      options?.bannerCoverProcessor ??
      ((buffer) => normalizeBannerJpeg(buffer, { ffmpegPath: env.FFMPEG_PATH }))
  }

  async syncSubject(bangumiId: number): Promise<SyncSubjectResult> {
    const [subject, episodes] = await Promise.all([
      this.bangumi.getSubject(bangumiId),
      this.bangumi.getEpisodes(bangumiId),
    ])
    const mapping = mapSubject(bangumiId, subject, episodes, this.now())
    const { coverPath, bannerCoverPath } = await this.downloadCovers(bangumiId, subject)

    const { slug: _slug, ...animeData } = mapping.anime
    if (coverPath) animeData.coverPath = coverPath
    if (bannerCoverPath) animeData.bannerCoverPath = bannerCoverPath

    return this.prisma.$transaction(async (tx) => {
      const anime = await tx.anime.upsert({
        where: { bangumiId },
        create: {
          bangumiId,
          ...mapping.anime,
          ...(coverPath ? { coverPath } : {}),
          ...(bannerCoverPath ? { bannerCoverPath } : {}),
        },
        update: animeData,
        select: { id: true, slug: true },
      })

      for (const episode of mapping.episodes) {
        const update = this.episodeUpdateData(episode)
        await tx.episode.upsert({
          where: { animeId_number: { animeId: anime.id, number: episode.number } },
          create: { animeId: anime.id, ...episode, provisional: false },
          update,
        })
      }

      return {
        animeId: anime.id,
        slug: anime.slug,
        episodeCount: mapping.episodes.length,
        coverDownloaded: coverPath !== null,
      }
    })
  }

  async updateAirings(): Promise<UpdateAiringsResult> {
    const rows = await this.prisma.anime.findMany({
      where: {
        status: { in: [AnimeStatus.AIRING, AnimeStatus.UPCOMING] },
        bangumiId: { not: null },
      },
      orderBy: { updatedAt: 'asc' },
      take: MAX_AIRING_SYNC,
      select: { bangumiId: true },
    })

    let synced = 0
    let failed = 0
    for (const row of rows) {
      if (row.bangumiId === null) continue
      try {
        await this.syncSubject(row.bangumiId)
        synced += 1
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : 'unknown error'
        this.logger.warn(`Bangumi sync failed for subject ${row.bangumiId}: ${message}`)
      }
    }
    return { synced, failed }
  }

  private episodeUpdateData(episode: EpisodeMapping): Prisma.EpisodeUpdateInput {
    const update: Prisma.EpisodeUpdateInput = {
      number: episode.number,
      sort: episode.sort,
      title: episode.title,
      provisional: false,
    }
    if (episode.titleJa !== null) update.titleJa = episode.titleJa
    if (episode.airDate !== null) update.airDate = episode.airDate
    if (episode.durationSec !== null) update.durationSec = episode.durationSec
    return update
  }

  /**
   * Downloads only the native-resolution banner derivative for an existing
   * catalog row. Used by the one-time banner cover backfill script.
   */
  async syncBannerCover(bangumiId: number, fileStem: string): Promise<string | null> {
    const subject = await this.bangumi.getSubject(bangumiId)
    return this.downloadBannerCover(bangumiId, subject, fileStem)
  }

  private async fetchCoverOriginal(
    bangumiId: number,
    subject: BangumiSubject,
  ): Promise<Buffer | null> {
    const raw = subject.images?.large ?? subject.images?.common ?? subject.images?.medium
    if (!raw) return null

    const url = isAllowedCoverUrl(raw)
    if (!url) {
      this.logger.warn(`Skipped cover for subject ${bangumiId}: unsupported image URL`)
      return null
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.coverTimeoutMs)
    timer.unref()

    try {
      const response = await this.fetchImpl(url.toString(), {
        headers: {
          'User-Agent': env.BANGUMI_USER_AGENT,
          Accept: 'image/*',
          Referer: 'https://bgm.tv/',
        },
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok) return null

      const contentType = response.headers.get('content-type')
      if (contentType && !contentType.toLowerCase().startsWith('image/')) return null

      const declaredLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > COVER_MAX_BYTES) return null

      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length === 0 || buffer.length > COVER_MAX_BYTES) return null
      return buffer
    } catch (error) {
      if (isAbortError(error)) {
        this.logger.warn(`Cover download timed out for subject ${bangumiId}`)
      } else {
        const message = error instanceof Error ? error.message : 'unknown error'
        this.logger.warn(`Cover download failed for subject ${bangumiId}: ${message}`)
      }
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  private async processCover(
    bangumiId: number,
    label: string,
    processor: CoverProcessor,
    original: Buffer,
  ): Promise<Buffer | null> {
    try {
      const processed = await processor(original)
      if (processed.length === 0 || processed.length > COVER_MAX_BYTES) return null
      return processed
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error'
      this.logger.warn(`${label} resize failed for subject ${bangumiId}: ${message}`)
      return null
    }
  }

  private async writeCoverFile(filename: string, bytes: Buffer): Promise<void> {
    const directory = path.join(this.mediaRoot, 'covers')
    const temporaryDirectory = path.join(directory, '.tmp')
    await mkdir(temporaryDirectory, { recursive: true })
    const target = path.join(directory, filename)
    const temporary = path.join(
      temporaryDirectory,
      `${filename.replace(/\.jpg$/i, '')}-${randomUUID()}.jpg`,
    )
    try {
      await writeFile(temporary, bytes)
      await rename(temporary, target)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  private async downloadCovers(
    bangumiId: number,
    subject: BangumiSubject,
  ): Promise<DownloadedCovers> {
    const original = await this.fetchCoverOriginal(bangumiId, subject)
    if (!original) return { coverPath: null, bannerCoverPath: null }

    const cover = await this.processCover(bangumiId, 'Cover', this.coverProcessor, original)
    if (!cover) return { coverPath: null, bannerCoverPath: null }

    const banner = await this.processCover(
      bangumiId,
      'Banner cover',
      this.bannerCoverProcessor,
      original,
    )

    const coverFilename = `bgm-${bangumiId}.jpg`
    try {
      await this.writeCoverFile(coverFilename, cover)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error'
      this.logger.warn(`Cover write failed for subject ${bangumiId}: ${message}`)
      return { coverPath: null, bannerCoverPath: null }
    }

    let bannerCoverPath: string | null = null
    if (banner) {
      const bannerFilename = `bgm-${bangumiId}-banner.jpg`
      try {
        await this.writeCoverFile(bannerFilename, banner)
        bannerCoverPath = `/media/covers/${bannerFilename}`
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error'
        this.logger.warn(`Banner cover write failed for subject ${bangumiId}: ${message}`)
      }
    }

    return { coverPath: `/media/covers/${coverFilename}`, bannerCoverPath }
  }

  private async downloadBannerCover(
    bangumiId: number,
    subject: BangumiSubject,
    fileStem: string,
  ): Promise<string | null> {
    const original = await this.fetchCoverOriginal(bangumiId, subject)
    if (!original) return null

    const banner = await this.processCover(
      bangumiId,
      'Banner cover',
      this.bannerCoverProcessor,
      original,
    )
    if (!banner) return null

    const filename = `${safeCoverStem(fileStem, `bgm-${bangumiId}`)}-banner.jpg`
    try {
      await this.writeCoverFile(filename, banner)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error'
      this.logger.warn(`Banner cover write failed for subject ${bangumiId}: ${message}`)
      return null
    }
    return `/media/covers/${filename}`
  }
}
