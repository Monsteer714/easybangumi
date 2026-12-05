import { apiFetch } from './client'
import type { ApiPlaybackResponse } from './types'

export function getPlaybackByEpisode(episodeId: string): Promise<ApiPlaybackResponse> {
  return apiFetch<ApiPlaybackResponse>(
    `/playback/episodes/${encodeURIComponent(episodeId)}`,
  )
}

export function getPlaybackByAnimeEpisode(
  slug: string,
  episodeNumber: number,
): Promise<ApiPlaybackResponse> {
  return apiFetch<ApiPlaybackResponse>(
    `/playback/anime/${encodeURIComponent(slug)}/episodes/${episodeNumber}`,
  )
}
