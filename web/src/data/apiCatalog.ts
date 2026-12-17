import type { ApiAnimeDetail, ApiAnimeStatus, ApiAnimeSummary } from '../api/types'
import type { Anime, AnimeStatus, Episode } from '../types'

const STATUS_MAP: Record<ApiAnimeStatus, AnimeStatus> = {
  AIRING: 'airing',
  FINISHED: 'finished',
  UPCOMING: 'upcoming',
}

const DEFAULT_ACCENT: [string, string] = ['#8b5cf6', '#22d3ee']

function toDateOnly(value: string | null): string | null {
  if (!value) return null
  const date = value.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
}

function mapEpisode(
  episode: ApiAnimeDetail['episodes'][number],
  fallbackDuration: number,
): Episode {
  return {
    number: episode.number,
    title: episode.title ?? '',
    titleJa: episode.titleJa ?? '',
    airDate: toDateOnly(episode.airDate),
    duration:
      episode.durationSec != null ? Math.max(1, Math.round(episode.durationSec)) : fallbackDuration,
  }
}

function placeholderEpisodes(airedEpisodes: number): Episode[] {
  const count = Math.max(0, Math.min(10_000, Math.floor(airedEpisodes)))
  return Array.from({ length: count }, (_, index) => ({
    number: index + 1,
    title: '',
    titleJa: '',
    airDate: null,
    duration: 1440,
  }))
}

function mapCatalogItem(item: ApiAnimeSummary, seed: Anime | undefined, index: number): Anime {
  return {
    id: seed?.id ?? 10_000 + index,
    slug: item.slug,
    title: item.titleCn || seed?.title || item.slug,
    titleJa: item.titleJa || seed?.titleJa || '',
    titleRomaji: item.titleRomaji ?? seed?.titleRomaji ?? '',
    cover: item.coverPath ?? seed?.cover ?? `/covers/${item.slug}.jpg`,
    bannerCover: item.bannerCoverPath ?? seed?.bannerCover,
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
    episodes: seed?.episodes ?? placeholderEpisodes(item.airedEpisodes),
  }
}

/**
 * Merges API catalog rows over the optional demo seed. The API is authoritative
 * for every field it returns; production passes no seed so no demo row can leak
 * into the catalog.
 */
export function mapCatalogItems(
  items: ApiAnimeSummary[],
  seedBySlug?: Map<string, Anime>,
): Anime[] {
  return items.map((item, index) => mapCatalogItem(item, seedBySlug?.get(item.slug), index))
}

/**
 * Detail responses replace the seed episode list and synopsis. Covers come
 * from the API media path; seed-only presentation fields remain optional.
 */
export function mapAnimeDetail(detail: ApiAnimeDetail, seedBySlug?: Map<string, Anime>): Anime {
  const seed = seedBySlug?.get(detail.slug)
  const base = mapCatalogItem(detail, seed, 0)
  const fallbackDuration = base.duration > 0 ? base.duration * 60 : 1440
  return {
    ...base,
    synopsis: detail.synopsis ?? base.synopsis,
    totalEpisodes: detail.totalEpisodes ?? base.totalEpisodes,
    episodes: [...detail.episodes]
      .sort((left, right) => left.number - right.number)
      .map((episode) => mapEpisode(episode, fallbackDuration)),
  }
}
