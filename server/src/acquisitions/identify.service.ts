import { Injectable, NotFoundException } from '@nestjs/common'
import { Prisma, type Anime } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'

const AUTO_MATCH_THRESHOLD = 0.9
const SAME_TITLE_THRESHOLD = 0.9
const MAX_CANDIDATES = 20

const VIDEO_EXTENSION = /\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts|flv|wmv|rmvb|ogm)$/i
const LEADING_GROUP = /^\s*\[([^\]]{1,60})\]\s*/
const SXXE_PATTERN = /(?<![A-Za-z0-9])S(\d{1,2})[ ._-]?E(\d{1,4})(?:v\d+)?/i
const CHINESE_EPISODE_PATTERN = /第\s*(\d{1,4}(?:\.\d+)?)\s*[话話集]/
const EPISODE_TOKEN_PATTERN =
  /(?<![A-Za-z0-9])(?:EP?|Episode)\s*[._ -]?\s*(\d{1,4}(?:\.\d+)?)(?:v\d+)?/i
const DASH_EPISODE_PATTERN = /\s[-–—~]\s*(\d{1,4}(?:\.\d+)?)(?:v\d+)?(?=\s|[._\-[(]|$)/i
const BRACKET_NUMBER_PATTERN = /[[(]\s*(\d{1,4}(?:\.\d+)?)(?:v\d+)?\s*[\])]/g
const TRAILING_NUMBER_PATTERN =
  /(?:^|[\s._])(\d{1,4}(?:\.\d+)?)(?:v\d+)?(?=\s|[._\-[(]|$)/g
const RESOLUTION_PATTERN =
  /(?<![A-Za-z0-9])(\d{3,4})[pP](?![A-Za-z0-9])|(?<![A-Za-z0-9])(4[kK])(?![A-Za-z0-9])|(?<![A-Za-z0-9])(\d{3,4})\s*[xX]\s*(\d{3,4})(?![A-Za-z0-9])/
const YEAR_PATTERN = /(?<!\d)((?:19|20)\d{2})(?!\d)/

const RESOLUTION_VALUES = new Set([360, 480, 540, 576, 720, 1080, 1440, 2160])

const TAG_TOKENS = new Set([
  'web',
  'webdl',
  'webrip',
  'web-dl',
  'bd',
  'bdrip',
  'bluray',
  'blu-ray',
  'hdtv',
  'dvd',
  'dvdrip',
  'uhd',
  'hevc',
  'avc',
  'x264',
  'x265',
  'h264',
  'h265',
  '10bit',
  '8bit',
  'hi10p',
  'ma10p',
  'aac',
  'flac',
  'opus',
  'dts',
  'ac3',
  'eac3',
  'truehd',
  'mp3',
  'chs',
  'cht',
  'gb',
  'big5',
  'jpn',
  'jap',
  'eng',
  'sc',
  'tc',
  'tcsc',
  'scjp',
  'v2',
  'v3',
  'repack',
  'proper',
  'raw',
  'sub',
  'subs',
  'multi',
  'batch',
  'complete',
  'uncensored',
  'baha',
  'b-global',
  'bglobal',
  'cr',
  'abema',
  'netflix',
  'amzn',
  'disney',
  'hulu',
])

const MATCH_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'de',
  'ga',
  'no',
  'of',
  'on',
  'the',
  'to',
  'wa',
])

type AnimeCandidate = Pick<
  Anime,
  'id' | 'titleCn' | 'titleJa' | 'titleRomaji' | 'year' | 'totalEpisodes'
>

interface EpisodeMarker {
  index: number
  length: number
  season: number | null
  episode: number
}

interface ScoredCandidate {
  candidate: AnimeCandidate
  confidence: number
  titleScore: number
  season: number
}

export interface ParsedRelease {
  title: string
  normalizedTitle: string
  season: number | null
  episode: number | null
  resolution: string | null
  group: string | null
  year: number | null
}

export interface IdentifyOptions {
  animeId?: string
  title?: string
}

export interface IdentifyResult {
  animeId: string | null
  episodeNumber: number | null
  confidence: number
  needsReview: boolean
  candidateTitle: string | null
}

function extractResolution(text: string): string | null {
  const match = RESOLUTION_PATTERN.exec(text)
  if (!match) return null
  if (match[1]) return `${match[1]}p`
  if (match[2]) return match[2].toUpperCase()
  if (match[4]) {
    const height = Number(match[4])
    return `${height >= 2000 ? 2160 : height}p`
  }
  return null
}

function extractYear(text: string): number | null {
  const match = YEAR_PATTERN.exec(text)
  return match ? Number(match[1]) : null
}

function isEpisodeNumber(value: number): boolean {
  if (!Number.isFinite(value) || value <= 0 || value > 999) return false
  if (value >= 1900 && value <= 2099) return false
  return !RESOLUTION_VALUES.has(Math.trunc(value))
}

function findEpisodeMarker(text: string): EpisodeMarker | null {
  const sxxe = SXXE_PATTERN.exec(text)
  if (sxxe) {
    return {
      index: sxxe.index,
      length: sxxe[0].length,
      season: Number(sxxe[1]),
      episode: Number(sxxe[2]),
    }
  }

  const chinese = CHINESE_EPISODE_PATTERN.exec(text)
  if (chinese) {
    return {
      index: chinese.index,
      length: chinese[0].length,
      season: null,
      episode: Number(chinese[1]),
    }
  }

  const token = EPISODE_TOKEN_PATTERN.exec(text)
  if (token) {
    return {
      index: token.index,
      length: token[0].length,
      season: null,
      episode: Number(token[1]),
    }
  }

  const dash = DASH_EPISODE_PATTERN.exec(text)
  if (dash) {
    return {
      index: dash.index,
      length: dash[0].length,
      season: null,
      episode: Number(dash[1]),
    }
  }

  BRACKET_NUMBER_PATTERN.lastIndex = 0
  let bracket: RegExpExecArray | null
  while ((bracket = BRACKET_NUMBER_PATTERN.exec(text)) !== null) {
    const value = Number(bracket[1])
    if (isEpisodeNumber(value)) {
      return { index: bracket.index, length: bracket[0].length, season: null, episode: value }
    }
  }

  TRAILING_NUMBER_PATTERN.lastIndex = 0
  let trailing: RegExpExecArray | null
  let last: EpisodeMarker | null = null
  while ((trailing = TRAILING_NUMBER_PATTERN.exec(text)) !== null) {
    const value = Number(trailing[1])
    if (isEpisodeNumber(value)) {
      last = { index: trailing.index, length: trailing[0].length, season: null, episode: value }
    }
  }
  return last
}

function extractSeason(text: string, marker: EpisodeMarker | null): number | null {
  if (marker?.season != null) return marker.season

  const chinese = /第\s*(\d{1,2})\s*[季期]/.exec(text)
  if (chinese) return Number(chinese[1])

  const ordinal = /(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s*season/i.exec(text)
  if (ordinal) return Number(ordinal[1])

  const named = /(?<![A-Za-z0-9])season\s*(\d{1,2})(?![A-Za-z0-9])/i.exec(text)
  if (named) return Number(named[1])

  const short = /(?<![A-Za-z0-9])S(\d{1,2})(?![A-Za-z0-9])/i.exec(text)
  return short ? Number(short[1]) : null
}

function stripSeasonMarkers(value: string): string {
  return value
    .replace(/(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+season(?![A-Za-z0-9])/gi, ' ')
    .replace(/(?<![A-Za-z0-9])season\s*\d{1,2}(?![A-Za-z0-9])/gi, ' ')
    .replace(/第\s*\d{1,2}\s*[季期]/g, ' ')
    .replace(/(?<![A-Za-z0-9])S\d{1,2}(?![A-Za-z0-9])/gi, ' ')
}

function candidateSeasonOf(candidate: AnimeCandidate): number | null {
  for (const title of [candidate.titleCn, candidate.titleJa, candidate.titleRomaji]) {
    if (typeof title !== 'string' || title.trim().length === 0) continue
    const season = extractSeason(title, null)
    if (season != null) return season
  }
  return null
}

function isTagSegment(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  if (/^(?:19|20)\d{2}$/.test(trimmed)) return true
  if (/^(?:19|20)\d{2}[-–](?:19|20)\d{2}$/.test(trimmed)) return true
  if (/^[0-9a-f]{8,}$/i.test(trimmed)) return true
  if (/^v\d+$/i.test(trimmed)) return true
  if (RESOLUTION_PATTERN.test(trimmed)) return true
  if (/字幕|简繁|繁體|简体/.test(trimmed)) return true

  const tokens = trimmed
    .toLowerCase()
    .split(/[^a-z0-9+-]+/)
    .filter(Boolean)
  if (tokens.length === 0) return true

  return tokens.every(
    (token) => TAG_TOKENS.has(token) || (/^\d+$/.test(token) && token.length <= 2),
  )
}

function cleanTitle(raw: string): string {
  let value = raw
  value = value.replace(/[\[({]([^\])}]{0,80})[\]})]/g, (_full, inner: string) =>
    isTagSegment(inner) ? ' ' : ` ${inner} `,
  )
  value = value.replace(
    /(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+season(?![A-Za-z0-9])/gi,
    ' ',
  )
  value = value.replace(/(?<![A-Za-z0-9])season\s*\d{1,2}(?![A-Za-z0-9])/gi, ' ')
  value = value.replace(/第\s*\d{1,2}\s*[季期]/g, ' ')
  value = value.replace(/(?<![A-Za-z0-9])S\d{1,2}(?![A-Za-z0-9])/gi, ' ')
  value = value.replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/g, ' ')
  value = value.replace(
    /(?<![A-Za-z0-9])(?:\d{3,4}[pP]|4[kK]|\d{3,4}\s*[xX]\s*\d{3,4})(?![A-Za-z0-9])/g,
    ' ',
  )
  value = value.replace(/_+/g, ' ')
  value = value.replace(/^[\s\-–—~:]+|[\s\-–—~:]+$/g, '')
  value = value.replace(/\s+/g, ' ').trim()
  return value
}

function normalizeTitle(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function diceCoefficient(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const value of left) {
    if (right.has(value)) intersection += 1
  }
  return (2 * intersection) / (left.size + right.size)
}

function bigrams(value: string): Set<string> {
  if (value.length === 0) return new Set()
  if (value.length === 1) return new Set([value])
  const result = new Set<string>()
  for (let index = 0; index < value.length - 1; index += 1) {
    result.add(value.slice(index, index + 2))
  }
  return result
}

function titleSimilarity(left: string, right: string): number {
  if (!left || !right) return 0
  if (left === right) return 1

  const compactLeft = left.replace(/\s+/g, '')
  const compactRight = right.replace(/\s+/g, '')
  if (compactLeft === compactRight) return 1

  const shorter = compactLeft.length <= compactRight.length ? compactLeft : compactRight
  const longer = compactLeft.length <= compactRight.length ? compactRight : compactLeft
  if (shorter.length >= 3 && longer.includes(shorter)) {
    return Math.min(0.95, 0.75 + 0.2 * (shorter.length / longer.length))
  }

  const tokenScore = diceCoefficient(
    new Set(left.split(' ').filter(Boolean)),
    new Set(right.split(' ').filter(Boolean)),
  )
  const characterScore = diceCoefficient(bigrams(compactLeft), bigrams(compactRight))
  return Math.max(tokenScore, characterScore)
}

function scoreYear(parsedYear: number | null, candidateYear: number | null): number {
  if (parsedYear == null || candidateYear == null) return 0.5
  if (parsedYear === candidateYear) return 1
  return Math.abs(parsedYear - candidateYear) === 1 ? 0.6 : 0
}

function scoreEpisode(episode: number | null, totalEpisodes: number | null): number {
  if (episode == null || totalEpisodes == null) return 0.5
  return episode >= 1 && episode <= totalEpisodes ? 1 : 0
}

@Injectable()
export class IdentifyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Parses common fansub release names without relying on Anitomy. This is a
   * heuristic: ambiguous names are reported with a low confidence and are
   * routed to manual review instead of being guessed into the catalog.
   */
  parseReleaseName(filename: string, fallbackTitle?: string): ParsedRelease {
    const input = filename.trim()
    const basename = input.split(/[\\/]/).pop() ?? input
    const name = basename.replace(VIDEO_EXTENSION, '')

    const groupMatch = LEADING_GROUP.exec(name)
    const groupValue = groupMatch?.[1]?.trim() ?? null
    const group = groupValue && !isTagSegment(groupValue) ? groupValue : null
    const working = groupMatch ? name.slice(groupMatch[0].length) : name

    const marker = findEpisodeMarker(working)
    const season = extractSeason(working, marker) ?? extractSeason(name, null)
    const resolution = extractResolution(name)
    const year = extractYear(name)

    const titleSource = marker ? working.slice(0, marker.index) : working
    let title = cleanTitle(titleSource)
    if (!title && fallbackTitle) title = cleanTitle(fallbackTitle)
    if (!title) title = 'Unknown'

    return {
      title: title.slice(0, 300),
      normalizedTitle: normalizeTitle(title),
      season,
      episode: marker?.episode ?? null,
      resolution,
      group,
      year,
    }
  }

  async identify(filename: string, options: IdentifyOptions = {}): Promise<IdentifyResult> {
    const parsed = this.parseReleaseName(filename, options.title)

    if (options.animeId) {
      const anime = await this.prisma.anime.findUnique({
        where: { id: options.animeId },
        select: { id: true, titleCn: true },
      })
      if (!anime) throw new NotFoundException('Anime not found')
      return {
        animeId: anime.id,
        episodeNumber: parsed.episode,
        confidence: 1,
        needsReview: parsed.episode == null,
        candidateTitle: anime.titleCn,
      }
    }

    const keyword = parsed.normalizedTitle
    if (!keyword) {
      return {
        animeId: null,
        episodeNumber: parsed.episode,
        confidence: 0,
        needsReview: true,
        candidateTitle: null,
      }
    }

    let candidates = await this.searchCandidates(keyword)
    if (candidates.length === 0) {
      const fallbackToken = keyword
        .split(' ')
        .filter((token) => token.length >= 3 && !MATCH_STOP_WORDS.has(token))
        .sort((left, right) => right.length - left.length)[0]
      if (fallbackToken) candidates = await this.searchCandidates(fallbackToken)
    }

    let best: ScoredCandidate | null = null
    const scored: ScoredCandidate[] = []
    for (const candidate of candidates) {
      const titles = [candidate.titleCn, candidate.titleJa, candidate.titleRomaji].filter(
        (title): title is string => typeof title === 'string' && title.trim().length > 0,
      )
      const titleScore = titles.reduce(
        (score, title) =>
          Math.max(score, titleSimilarity(keyword, normalizeTitle(stripSeasonMarkers(title)))),
        0,
      )
      if (titleScore < 0.45) continue

      // An unmarked catalog title is treated as season one. An explicit season
      // in the release name may only match that same season.
      const season = candidateSeasonOf(candidate) ?? 1
      if (parsed.season != null && season !== parsed.season) continue

      const confidence =
        titleScore * 0.7 +
        scoreYear(parsed.year, candidate.year) * 0.15 +
        scoreEpisode(parsed.episode, candidate.totalEpisodes) * 0.15
      const entry: ScoredCandidate = { candidate, confidence, titleScore, season }
      scored.push(entry)
      if (!best || confidence > best.confidence) {
        best = entry
      }
    }

    if (!best) {
      return {
        animeId: null,
        episodeNumber: parsed.episode,
        confidence: 0,
        needsReview: true,
        candidateTitle: null,
      }
    }

    // Without a season in the filename, same-title entries from different
    // seasons are indistinguishable even when one has a stronger year match.
    const seasonAmbiguous =
      parsed.season == null &&
      new Set(
        scored
          .filter((entry) => entry.titleScore >= SAME_TITLE_THRESHOLD)
          .map((entry) => entry.season),
      ).size > 1

    const confidence = Math.round(best.confidence * 1000) / 1000
    return {
      animeId: best.candidate.id,
      episodeNumber: parsed.episode,
      confidence,
      needsReview:
        parsed.episode == null ||
        confidence < AUTO_MATCH_THRESHOLD ||
        seasonAmbiguous,
      candidateTitle: best.candidate.titleCn,
    }
  }

  private searchCandidates(keyword: string): Promise<AnimeCandidate[]> {
    const contains = { contains: keyword, mode: Prisma.QueryMode.insensitive } as const
    return this.prisma.anime.findMany({
      where: {
        OR: [
          { titleCn: contains },
          { titleJa: contains },
          { titleRomaji: contains },
        ],
      },
      take: MAX_CANDIDATES,
      select: {
        id: true,
        titleCn: true,
        titleJa: true,
        titleRomaji: true,
        year: true,
        totalEpisodes: true,
      },
    })
  }
}
