import type { AnimeUpdateView } from '../lib/activity'
import { animeList } from './anime'

const DAY_MS = 86_400_000
const UTC8_MS = 8 * 3_600_000

function utc8Day(timestamp: number): string {
  return new Date(timestamp + UTC8_MS).toISOString().slice(0, 10)
}

function latestWeekdayAt(weekday: number, now: number): number {
  const date = new Date(now)
  date.setHours(22, 30, 0, 0)
  const today = date.getDay() === 0 ? 7 : date.getDay()
  const offset = weekday - today
  const stamp = date.getTime() + offset * DAY_MS
  return stamp > now ? stamp - 7 * DAY_MS : stamp
}

/**
 * Demo-only update feed synthesized from the local demo catalog. Production
 * builds and the default dev server use `GET /api/anime/updates` instead.
 */
export function demoAnimeUpdates(now = Date.now()): AnimeUpdateView[] {
  const items: AnimeUpdateView[] = []
  animeList.forEach((anime, index) => {
    if (anime.status !== 'airing' || anime.airedEpisodes <= 0) return
    const episodeNumber = Math.max(
      1,
      Math.min(
        anime.airedEpisodes,
        anime.totalEpisodes > 0 ? anime.totalEpisodes : anime.airedEpisodes,
      ),
    )
    const readyAt =
      anime.weekday && anime.weekday >= 1 && anime.weekday <= 7
        ? latestWeekdayAt(anime.weekday, now)
        : now - (index + 1) * 3_600_000
    const day = utc8Day(readyAt)
    const episode = anime.episodes.find((item) => item.number === episodeNumber)
    items.push({
      key: `${anime.slug}:${day}`,
      animeId: String(anime.id),
      slug: anime.slug,
      title: anime.title,
      titleJa: anime.titleJa,
      cover: anime.cover,
      banner: anime.bannerCover ?? anime.cover,
      episodeNumber,
      episodeTitle: episode?.title ? episode.title : null,
      day,
      readyAt,
    })
  })
  return items.sort((left, right) => right.readyAt - left.readyAt)
}
