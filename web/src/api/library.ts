import { apiFetch } from './client'
import type {
  ApiContinueWatchingItem,
  ApiDeleteResult,
  ApiLibraryEntry,
  ApiLibraryStats,
  ApiLibraryStatus,
  ApiProgressHistoryPage,
  ApiProgressInput,
  ApiSavedLibraryEntry,
  ApiSavedProgress,
} from './types'

export function listLibrary(
  status?: ApiLibraryStatus,
  signal?: AbortSignal,
): Promise<ApiLibraryEntry[]> {
  return apiFetch<ApiLibraryEntry[]>('/library', {
    query: status ? { status } : undefined,
    signal,
  })
}

export function continueWatching(): Promise<ApiContinueWatchingItem[]> {
  return apiFetch<ApiContinueWatchingItem[]>('/library/continue')
}

export function getLibraryStats(): Promise<ApiLibraryStats> {
  return apiFetch<ApiLibraryStats>('/library/stats')
}

export function setLibraryStatus(
  animeId: string,
  status: ApiLibraryStatus,
  signal?: AbortSignal,
): Promise<ApiSavedLibraryEntry> {
  return apiFetch<ApiSavedLibraryEntry>(`/library/${encodeURIComponent(animeId)}`, {
    method: 'PUT',
    json: { status },
    signal,
  })
}

export function removeLibraryEntry(
  animeId: string,
  signal?: AbortSignal,
): Promise<ApiDeleteResult> {
  return apiFetch<ApiDeleteResult>(`/library/${encodeURIComponent(animeId)}`, {
    method: 'DELETE',
    signal,
  })
}

export interface ProgressHistoryParams {
  q?: string
  cursor?: string
  limit?: number
}

export function getProgressHistory(
  params: ProgressHistoryParams = {},
  signal?: AbortSignal,
): Promise<ApiProgressHistoryPage> {
  return apiFetch<ApiProgressHistoryPage>('/progress/history', {
    query: { q: params.q, cursor: params.cursor, limit: params.limit },
    signal,
  })
}

export function saveProgress(
  episodeId: string,
  input: ApiProgressInput,
  signal?: AbortSignal,
): Promise<ApiSavedProgress> {
  return apiFetch<ApiSavedProgress>(`/progress/${encodeURIComponent(episodeId)}`, {
    method: 'PUT',
    json: input,
    signal,
  })
}
