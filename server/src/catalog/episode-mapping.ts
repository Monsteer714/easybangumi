import type { BangumiEpisode } from '../bangumi/bangumi.client'

export const MAX_BANGUMI_EPISODE_ID = 2_147_483_647

export interface BangumiEpisodeMapping {
  bangumiEpisodeId: number | null
  number: number
  sort: number | null
  title: string
  titleJa: string | null
  airDate: Date | null
  durationSec: number | null
}

export function cleanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return (
    value
      // eslint-disable-next-line no-control-regex -- Strips C0 control characters except tab, LF, and CR from catalog text.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

export function parseDateOnly(value: unknown): Date | null {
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

export function parseDuration(value: unknown): number | null {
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

export function validateBangumiEpisodeId(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_BANGUMI_EPISODE_ID
    ? value
    : null
}

/**
 * Maps Bangumi main-story episodes to the catalog upsert shape. Catalog sync
 * and the episode backfill CLI share this function so episode-number matching
 * and id validation cannot drift between them.
 */
export function mapBangumiEpisodes(episodes: BangumiEpisode[]): BangumiEpisodeMapping[] {
  const mapped: BangumiEpisodeMapping[] = []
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
    mapped.push({
      bangumiEpisodeId: validateBangumiEpisodeId(episode.id),
      number,
      sort:
        typeof episode.sort === 'number' && Number.isInteger(episode.sort) ? episode.sort : null,
      title,
      titleJa: cleanText(episode.name) || null,
      airDate,
      durationSec: parseDuration(episode.duration),
    })
  }
  mapped.sort((left, right) => left.number - right.number)
  return mapped
}
