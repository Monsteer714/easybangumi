import type { ApiAnimeStatus, ApiAnimeSummary } from '../api/types'
import type { Anime, AnimeStatus } from '../types'

const STATUS_MAP: Record<ApiAnimeStatus, AnimeStatus> = {
  AIRING: 'airing',
  FINISHED: 'finished',
  UPCOMING: 'upcoming',
}

const DEFAULT_ACCENT: [string, string] = ['#8b5cf6', '#22d3ee']

/**
 * Merges API catalog rows over the demo seed. The API is authoritative for the
 * fields it returns; the seed still supplies detail-only presentation fields
 * and local covers until phase 2 fetches detail/episode data and media auth.
 */
export function mapCatalogItems(
  items: ApiAnimeSummary[],
  seedBySlug: Map<string, Anime>,
): Anime[] {
  return items.map((item, index) => {
    const seed = seedBySlug.get(item.slug)
    return {
      id: seed?.id ?? 10_000 + index,
      slug: item.slug,
      title: item.titleCn || seed?.title || item.slug,
      titleJa: item.titleJa || seed?.titleJa || '',
      titleRomaji: item.titleRomaji ?? seed?.titleRomaji ?? '',
      cover: seed?.cover ?? `/covers/${item.slug}.jpg`,
      synopsis: seed?.synopsis ?? '',
      date: seed?.date ?? '',
      year: item.year,
      season: item.season ?? seed?.season ?? '',
      status: STATUS_MAP[item.status],
      totalEpisodes: item.totalEpisodes ?? seed?.totalEpisodes ?? 0,
      airedEpisodes: item.airedEpisodes,
      rating: item.rating ?? seed?.rating ?? 0,
      rank: item.rank,
      votes: item.votes ?? seed?.votes ?? 0,
      popularity: seed?.popularity ?? 0,
      weekday: item.weekday ?? seed?.weekday ?? null,
      studio: item.studio ?? seed?.studio ?? '',
      source: item.source ?? seed?.source ?? '',
      genres: item.genres.length > 0 ? item.genres : (seed?.genres ?? []),
      note: seed?.note ?? '',
      accent: seed?.accent ?? DEFAULT_ACCENT,
      duration: seed?.duration ?? 24,
      episodes: seed?.episodes ?? [],
    }
  })
}
