import { apiFetch } from './client'
import type {
  ApiAcquisitionStats,
  ApiBangumiSearchResult,
  ApiBatchTasksInput,
  ApiBatchTaskResultSet,
  ApiBindRssItemInput,
  ApiCatalogImportResult,
  ApiConfirmMatchInput,
  ApiCreateFeedInput,
  ApiCreateMagnetInput,
  ApiDeleteTaskResult,
  ApiRssFeed,
  ApiRssItemBindResult,
  ApiRssItemList,
  ApiRssSyncJob,
  ApiRssSyncQueued,
  ApiSystemStatus,
  ApiTask,
  ApiTaskControlResult,
  ApiTaskList,
  ApiTaskState,
  ApiUpdateFeedInput,
} from './types'

export interface TaskListParams {
  state?: ApiTaskState
  page?: number
  pageSize?: number
}

export function listTasks(
  params: TaskListParams = {},
  signal?: AbortSignal,
): Promise<ApiTaskList> {
  return apiFetch<ApiTaskList>('/admin/tasks', { query: { ...params }, signal })
}

export function createMagnet(
  input: ApiCreateMagnetInput,
  signal?: AbortSignal,
): Promise<ApiTask> {
  return apiFetch<ApiTask>('/admin/acquisitions', {
    method: 'POST',
    json: input,
    signal,
  })
}

export function batchTaskAction(
  input: ApiBatchTasksInput,
  signal?: AbortSignal,
): Promise<ApiBatchTaskResultSet> {
  return apiFetch<ApiBatchTaskResultSet>('/admin/tasks/batch', {
    method: 'POST',
    json: input,
    signal,
  })
}

export function retryTask(id: string, signal?: AbortSignal): Promise<ApiTask> {
  return apiFetch<ApiTask>(`/admin/tasks/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
    signal,
  })
}

export function deleteTask(id: string, signal?: AbortSignal): Promise<ApiDeleteTaskResult> {
  return apiFetch<ApiDeleteTaskResult>(`/admin/tasks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  })
}

export function pauseTask(
  id: string,
  signal?: AbortSignal,
): Promise<ApiTaskControlResult> {
  return apiFetch<ApiTaskControlResult>(
    `/admin/tasks/${encodeURIComponent(id)}/pause`,
    { method: 'POST', signal },
  )
}

export function resumeTask(
  id: string,
  signal?: AbortSignal,
): Promise<ApiTaskControlResult> {
  return apiFetch<ApiTaskControlResult>(
    `/admin/tasks/${encodeURIComponent(id)}/resume`,
    { method: 'POST', signal },
  )
}

export function confirmMatch(
  id: string,
  input: ApiConfirmMatchInput,
  signal?: AbortSignal,
): Promise<ApiTask> {
  return apiFetch<ApiTask>(
    `/admin/tasks/${encodeURIComponent(id)}/confirm`,
    { method: 'POST', json: input, signal },
  )
}

export function listFeeds(signal?: AbortSignal): Promise<ApiRssFeed[]> {
  return apiFetch<ApiRssFeed[]>('/admin/feeds', { signal })
}

export function syncFeeds(feedId?: string, signal?: AbortSignal): Promise<ApiRssSyncQueued> {
  return apiFetch<ApiRssSyncQueued>('/admin/feeds/sync', {
    method: 'POST',
    json: feedId ? { feedId } : {},
    signal,
  })
}

export function getRssSyncJob(
  id: string,
  signal?: AbortSignal,
): Promise<ApiRssSyncJob> {
  return apiFetch<ApiRssSyncJob>(`/admin/jobs/${encodeURIComponent(id)}`, { signal })
}

export function createFeed(
  input: ApiCreateFeedInput,
  signal?: AbortSignal,
): Promise<ApiRssFeed> {
  return apiFetch<ApiRssFeed>('/admin/feeds', {
    method: 'POST',
    json: input,
    signal,
  })
}

export function updateFeed(
  id: string,
  input: ApiUpdateFeedInput,
  signal?: AbortSignal,
): Promise<ApiRssFeed> {
  return apiFetch<ApiRssFeed>(`/admin/feeds/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    json: input,
    signal,
  })
}

export function deleteFeed(id: string, signal?: AbortSignal): Promise<{ id: string; deleted: true }> {
  return apiFetch<{ id: string; deleted: true }>(
    `/admin/feeds/${encodeURIComponent(id)}`,
    { method: 'DELETE', signal },
  )
}

export function listRssItems(
  params: { state?: string; page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<ApiRssItemList> {
  return apiFetch<ApiRssItemList>('/admin/rss/items', {
    query: { ...params },
    signal,
  })
}

export function bindRssItem(
  id: string,
  input: ApiBindRssItemInput,
  signal?: AbortSignal,
): Promise<ApiRssItemBindResult> {
  return apiFetch<ApiRssItemBindResult>(
    `/admin/rss/items/${encodeURIComponent(id)}/bind`,
    { method: 'POST', json: input, signal },
  )
}

export function ignoreRssItem(
  id: string,
  signal?: AbortSignal,
): Promise<ApiDeleteTaskResult> {
  return apiFetch<ApiDeleteTaskResult>(
    `/admin/rss/items/${encodeURIComponent(id)}`,
    { method: 'DELETE', signal },
  )
}

export function getAcquisitionStats(signal?: AbortSignal): Promise<ApiAcquisitionStats> {
  return apiFetch<ApiAcquisitionStats>('/admin/stats', { signal })
}

export function getSystemStatus(signal?: AbortSignal): Promise<ApiSystemStatus> {
  return apiFetch<ApiSystemStatus>('/admin/system/status', { signal })
}

export function searchBangumi(
  q: string,
  limit = 10,
  signal?: AbortSignal,
): Promise<ApiBangumiSearchResult> {
  return apiFetch<ApiBangumiSearchResult>('/admin/catalog/bangumi/search', {
    query: { q, limit },
    signal,
  })
}

export function importBangumi(
  bangumiId: number,
  signal?: AbortSignal,
): Promise<ApiCatalogImportResult> {
  return apiFetch<ApiCatalogImportResult>('/admin/catalog/bangumi/import', {
    method: 'POST',
    json: { bangumiId },
    signal,
  })
}
