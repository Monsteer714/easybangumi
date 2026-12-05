import { apiFetch } from './client'
import type { ApiPlaybackResponse } from './types'

export function getPlaybackByEpisode(
  episodeId: string,
  signal?: AbortSignal,
): Promise<ApiPlaybackResponse> {
  return apiFetch<ApiPlaybackResponse>(
    `/playback/episodes/${encodeURIComponent(episodeId)}`,
    { signal },
  )
}

export function getPlaybackByAnimeEpisode(
  slug: string,
  episodeNumber: number,
  signal?: AbortSignal,
): Promise<ApiPlaybackResponse> {
  return apiFetch<ApiPlaybackResponse>(
    `/playback/anime/${encodeURIComponent(slug)}/episodes/${episodeNumber}`,
    { signal },
  )
}
