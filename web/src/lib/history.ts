import type { ApiProgressHistoryItem } from '../api/types'
import type { Anime, ProgressEntry } from '../types'
import { formatTime } from './format'

export interface HistoryItemView {
  episodeId: string
  slug: string
  title: string
  titleJa: string
  titleRomaji: string | null
  cover: string | null
  episodeNumber: number
  episodeTitle: string | null
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: number
}

const DAY_MS = 86_400_000
const PAD = (value: number) => String(value).padStart(2, '0')

export function historyItemFromApi(item: ApiProgressHistoryItem): HistoryItemView {
  const updatedAt = Date.parse(item.updatedAt)
  return {
    episodeId: item.episodeId,
    slug: item.anime.slug,
    title: item.anime.titleCn || item.anime.titleJa,
    titleJa: item.anime.titleJa,
    titleRomaji: item.anime.titleRomaji,
    cover: item.anime.bannerCoverPath ?? item.anime.coverPath,
    episodeNumber: item.episode.number,
    episodeTitle: item.episode.title,
    positionSec: item.positionSec,
    durationSec: item.durationSec,
    completed: item.completed,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
  }
}

export function localHistoryItems(
  progress: ProgressEntry[],
  animeBySlug: ReadonlyMap<string, Anime>,
): HistoryItemView[] {
  // Collapse to each anime's most recently watched episode.
  const latestBySlug = new Map<string, ProgressEntry>()
  for (const entry of progress) {
    const current = latestBySlug.get(entry.slug)
    if (
      !current ||
      entry.updatedAt > current.updatedAt ||
      (entry.updatedAt === current.updatedAt && entry.episode > current.episode)
    ) {
      latestBySlug.set(entry.slug, entry)
    }
  }
  const items: HistoryItemView[] = []
  for (const entry of latestBySlug.values()) {
    const anime = animeBySlug.get(entry.slug)
    if (!anime) continue
    const episode = anime.episodes.find((candidate) => candidate.number === entry.episode)
    items.push({
      episodeId: `${entry.slug}:${entry.episode}`,
      slug: entry.slug,
      title: anime.title,
      titleJa: anime.titleJa,
      titleRomaji: anime.titleRomaji || null,
      cover: anime.bannerCover ?? anime.cover,
      episodeNumber: entry.episode,
      episodeTitle: episode?.title ? episode.title : null,
      positionSec: entry.seconds,
      durationSec: entry.duration,
      completed: entry.duration > 0 && entry.seconds / entry.duration >= 0.95,
      updatedAt: entry.updatedAt,
    })
  }
  return items.sort(
    (left, right) =>
      right.updatedAt - left.updatedAt || right.episodeId.localeCompare(left.episodeId),
  )
}

export function matchesHistoryQuery(item: HistoryItemView, query: string): boolean {
  const term = query.trim().toLowerCase()
  if (!term) return true
  return [item.title, item.titleJa, item.titleRomaji ?? ''].some((value) =>
    value.toLowerCase().includes(term),
  )
}

export function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function daysBeforeToday(timestamp: number, now: number): number {
  return Math.round((startOfLocalDay(now) - startOfLocalDay(timestamp)) / DAY_MS)
}

export function historyDayLabel(timestamp: number, now = Date.now()): string {
  const diffDays = daysBeforeToday(timestamp, now)
  if (diffDays === 0) return '今天'
  if (diffDays === 1) return '昨天'
  const date = new Date(timestamp)
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`
  return date.getFullYear() === new Date(now).getFullYear()
    ? monthDay
    : `${date.getFullYear()}年${monthDay}`
}

export interface HistoryDayGroup {
  key: string
  label: string
  items: HistoryItemView[]
}

export function groupHistoryByDay(items: HistoryItemView[], now = Date.now()): HistoryDayGroup[] {
  const groups: HistoryDayGroup[] = []
  const byKey = new Map<string, HistoryDayGroup>()
  for (const item of items) {
    const key = String(startOfLocalDay(item.updatedAt))
    let group = byKey.get(key)
    if (!group) {
      group = { key, label: historyDayLabel(item.updatedAt, now), items: [] }
      byKey.set(key, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

export function groupHistoryForPreview(
  items: HistoryItemView[],
  now = Date.now(),
): HistoryDayGroup[] {
  const groups: HistoryDayGroup[] = []
  const byLabel = new Map<string, HistoryDayGroup>()
  for (const item of items) {
    const diffDays = daysBeforeToday(item.updatedAt, now)
    const label = diffDays <= 0 ? '今天' : diffDays === 1 ? '昨天' : '更早'
    let group = byLabel.get(label)
    if (!group) {
      group = { key: label, label, items: [] }
      byLabel.set(label, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

export function formatHistoryClock(timestamp: number): string {
  const date = new Date(timestamp)
  return `${PAD(date.getHours())}:${PAD(date.getMinutes())}`
}

export function historyPreviewTime(timestamp: number, now = Date.now()): string {
  const clock = formatHistoryClock(timestamp)
  if (daysBeforeToday(timestamp, now) <= 1) return clock
  const date = new Date(timestamp)
  return `${date.getMonth() + 1}/${date.getDate()} ${clock}`
}

export function historyProgressPercent(item: HistoryItemView): number {
  if (item.completed) return 100
  if (item.durationSec <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((item.positionSec / item.durationSec) * 100)))
}

export function historySeenLabel(item: HistoryItemView): string {
  return item.completed ? '已看完' : `看到 ${formatTime(item.positionSec)}`
}
