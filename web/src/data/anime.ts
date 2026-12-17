import seed from './bangumi.seed.json'
import type { Anime } from '../types'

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
