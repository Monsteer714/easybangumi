import type { ApiAnimeUpdateItem } from '../api/types'

export interface AnimeUpdateView {
  key: string
  animeId: string
  slug: string
  title: string
  titleJa: string
  cover: string
  banner: string
  episodeNumber: number
  episodeTitle: string | null
  day: string
  readyAt: number
}

export function animeUpdateFromApi(item: ApiAnimeUpdateItem): AnimeUpdateView {
  const readyAt = Date.parse(item.readyAt)
  return {
    key: `${item.anime.id}:${item.day}`,
    animeId: item.anime.id,
    slug: item.anime.slug,
    title: item.anime.titleCn || item.anime.titleJa,
    titleJa: item.anime.titleJa,
    cover: item.anime.coverPath ?? item.anime.bannerCoverPath ?? '',
    banner: item.anime.bannerCoverPath ?? item.anime.coverPath ?? '',
    episodeNumber: item.episode.number,
    episodeTitle: item.episode.title,
    day: item.day,
    readyAt: Number.isFinite(readyAt) ? readyAt : Date.now(),
  }
}

export function formatUpdateDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) return day
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`
}
