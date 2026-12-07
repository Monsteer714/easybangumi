import { seasonFromTitle } from '../title-similarity'

/**
 * Returns the season encoded in an anime title, defaulting to the first.
 */
export function animeSeason(
  titles: Array<string | null | undefined>,
): number {
  for (const title of titles) {
    if (!title?.trim()) continue
    const season = seasonFromTitle(title)
    if (season != null) return season
  }
  return 1
}

/**
 * Release names often use absolute episode numbers while the catalog stores
 * season-relative numbers. The offset is applied to the parsed number before
 * an episode is created or bound.
 */
export function applyEpisodeOffset(episode: number, offset: number): number {
  return episode + offset
}

export function episodeFitsAnime(
  episode: number,
  totalEpisodes: number | null | undefined,
): boolean {
  if (!Number.isFinite(episode) || episode <= 0) return false
  return totalEpisodes == null || episode <= totalEpisodes
}

/**
 * A release that already names the target season (S02E01) uses relative
 * numbering, and a number that already fits the season is treated as relative
 * too. Only an unmarked, out-of-range number is assumed to be absolute.
 */
export function shouldApplyEpisodeOffset(
  parsedSeason: number | null | undefined,
  targetSeason: number,
  rawEpisode: number,
  totalEpisodes: number | null | undefined,
  offset: number,
): boolean {
  // Positive offsets are not supported: they are ambiguous with releases
  // that already use catalog numbering. The DB constraint rejects them.
  if (offset >= 0 || !Number.isFinite(offset)) return false
  if (parsedSeason != null && parsedSeason === targetSeason) return false
  if (
    totalEpisodes != null &&
    Number.isFinite(rawEpisode) &&
    rawEpisode > 0 &&
    rawEpisode <= totalEpisodes
  ) {
    return false
  }
  return true
}

/**
 * Resolves the catalog-relative episode for a release. A non-zero per-feed
 * offset is a legacy explicit override for a single-feed subscription and
 * always wins over the reusable per-anime mapping.
 */
export function resolveEpisodeNumber(
  rawEpisode: number,
  parsedSeason: number | null | undefined,
  targetSeason: number,
  totalEpisodes: number | null | undefined,
  feedOffset: number,
  animeOffset: number,
): number {
  if (feedOffset !== 0 && Number.isFinite(feedOffset)) {
    return rawEpisode + feedOffset
  }
  const offset = shouldApplyEpisodeOffset(
    parsedSeason,
    targetSeason,
    rawEpisode,
    totalEpisodes,
    animeOffset,
  )
    ? animeOffset
    : 0
  return rawEpisode + offset
}

export function episodeRangeReviewReason(
  title: string,
  episode: number,
  totalEpisodes: number | null | undefined,
): string | null {
  if (!Number.isFinite(episode) || episode <= 0) {
    return 'Could not determine a positive episode number'
  }
  if (totalEpisodes == null || episode <= totalEpisodes) return null
  return `Episode ${episode} is outside ${title} (${totalEpisodes} episodes); bind it manually or set an episode offset`
}
