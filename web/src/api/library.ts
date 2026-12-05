import { apiFetch } from './client'
import type {
  ApiContinueWatchingItem,
  ApiDeleteResult,
  ApiLibraryEntry,
  ApiLibraryStats,
  ApiLibraryStatus,
  ApiProgressInput,
  ApiSavedLibraryEntry,
  ApiSavedProgress,
} from './types'

export function listLibrary(status?: ApiLibraryStatus): Promise<ApiLibraryEntry[]> {
  return apiFetch<ApiLibraryEntry[]>('/library', {
    query: status ? { status } : undefined,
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
): Promise<ApiSavedLibraryEntry> {
  return apiFetch<ApiSavedLibraryEntry>(`/library/${encodeURIComponent(animeId)}`, {
    method: 'PUT',
    json: { status },
  })
}

export function removeLibraryEntry(animeId: string): Promise<ApiDeleteResult> {
  return apiFetch<ApiDeleteResult>(`/library/${encodeURIComponent(animeId)}`, {
    method: 'DELETE',
  })
}

export function saveProgress(
  episodeId: string,
  input: ApiProgressInput,
): Promise<ApiSavedProgress> {
  return apiFetch<ApiSavedProgress>(`/progress/${encodeURIComponent(episodeId)}`, {
    method: 'PUT',
    json: input,
  })
}
