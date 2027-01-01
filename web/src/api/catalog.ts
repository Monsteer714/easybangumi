import { apiFetch } from './client'
import type {
  ApiAnimeDetail,
  ApiAnimeList,
  ApiAnimeStatus,
  ApiAnimeUpdatesPage,
  ApiCalendarDay,
  ApiEpisodeSummary,
} from './types'

export type CatalogSort = 'rating' | 'popularity' | 'date' | 'title'

export interface CatalogListParams {
  q?: string
  genre?: string
  status?: ApiAnimeStatus
  sort?: CatalogSort
  page?: number
  pageSize?: number
}

export interface CatalogRequestOptions {
  signal?: AbortSignal
}

export function listAnime(
  params: CatalogListParams = {},
  options: CatalogRequestOptions = {},
): Promise<ApiAnimeList> {
  return apiFetch<ApiAnimeList>('/anime', { query: { ...params }, signal: options.signal })
}

export function getAnime(slug: string, signal?: AbortSignal): Promise<ApiAnimeDetail> {
  return apiFetch<ApiAnimeDetail>(`/anime/${encodeURIComponent(slug)}`, { signal })
}

export function getAnimeEpisodes(slug: string): Promise<ApiEpisodeSummary[]> {
  return apiFetch<ApiEpisodeSummary[]>(`/anime/${encodeURIComponent(slug)}/episodes`)
}

export function getCalendar(): Promise<ApiCalendarDay[]> {
  return apiFetch<ApiCalendarDay[]>('/anime/calendar')
}

export function getGenres(): Promise<string[]> {
  return apiFetch<string[]>('/anime/genres')
}

export interface AnimeUpdatesParams {
  cursor?: string
  limit?: number
}

export function getAnimeUpdates(
  params: AnimeUpdatesParams = {},
  options: CatalogRequestOptions = {},
): Promise<ApiAnimeUpdatesPage> {
  return apiFetch<ApiAnimeUpdatesPage>('/anime/updates', {
    query: { cursor: params.cursor, limit: params.limit },
    signal: options.signal,
  })
}
