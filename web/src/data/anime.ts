import seed from './bangumi.seed.json'
import type { Anime, Episode } from '../types'
import { todayWeekday } from '../lib/format'

const list = (seed.items as unknown as Anime[]).map((item) => ({
  ...item,
  episodes: [...item.episodes].sort((a, b) => a.number - b.number),
}))

export const animeList: Anime[] = list
export const animeMap = new Map(list.map((item) => [item.slug, item]))

export function getAnime(slug: string | undefined): Anime | undefined {
  return slug ? animeMap.get(slug) : undefined
}

export function isEpisodeAvailable(anime: Anime, episode: number): boolean {
  return episode > 0 && episode <= anime.airedEpisodes
}

export function getEpisode(anime: Anime, number: number): Episode | undefined {
  return anime.episodes.find((ep) => ep.number === number)
}

export const airingAnime = list
  .filter((item) => item.status === 'airing')
  .sort((a, b) => (a.weekday ?? 8) - (b.weekday ?? 8))

export const finishedAnime = list.filter((item) => item.status === 'finished')

export const allGenres = Array.from(new Set(list.flatMap((item) => item.genres)))

export const featured: Anime[] = [
  animeMap.get('kusuriya-s3')!,
  animeMap.get('frieren')!,
  animeMap.get('bocchi-the-rock')!,
]

export function relatedAnime(anime: Anime, count = 4, catalog: Anime[] = list): Anime[] {
  return catalog
    .filter((item) => item.slug !== anime.slug)
    .map((item) => {
      const shared = item.genres.filter((g) => anime.genres.includes(g)).length
      const studio = item.studio === anime.studio ? 1 : 0
      return { item, score: shared * 2 + studio }
    })
    .sort((a, b) => b.score - a.score || b.item.popularity - a.item.popularity)
    .slice(0, count)
    .map((entry) => entry.item)
}

export function scheduleForDay(day: number): Anime[] {
  return animeList.filter((item) => item.weekday === day && item.status === 'airing')
}

export const todaySchedule = scheduleForDay(todayWeekday())
