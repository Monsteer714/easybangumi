import { apiFetch } from './client'
import type {
  ApiAcquisitionStats,
  ApiConfirmMatchInput,
  ApiCreateMagnetInput,
  ApiDeleteTaskResult,
  ApiDownloadTask,
  ApiRssFeed,
  ApiRssSyncSummary,
  ApiTaskList,
  ApiTaskState,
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
): Promise<ApiDownloadTask> {
  return apiFetch<ApiDownloadTask>('/admin/acquisitions', {
    method: 'POST',
    json: input,
    signal,
  })
}

export function retryTask(id: string, signal?: AbortSignal): Promise<ApiDownloadTask> {
  return apiFetch<ApiDownloadTask>(`/admin/tasks/${encodeURIComponent(id)}/retry`, {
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

export function confirmMatch(
  id: string,
  input: ApiConfirmMatchInput,
  signal?: AbortSignal,
): Promise<ApiDownloadTask> {
  return apiFetch<ApiDownloadTask>(
    `/admin/tasks/${encodeURIComponent(id)}/confirm`,
    { method: 'POST', json: input, signal },
  )
}

export function listFeeds(signal?: AbortSignal): Promise<ApiRssFeed[]> {
  return apiFetch<ApiRssFeed[]>('/admin/feeds', { signal })
}

export function syncFeeds(feedId?: string, signal?: AbortSignal): Promise<ApiRssSyncSummary> {
  return apiFetch<ApiRssSyncSummary>('/admin/feeds/sync', {
    method: 'POST',
    json: feedId ? { feedId } : {},
    signal,
  })
}

export function getAcquisitionStats(signal?: AbortSignal): Promise<ApiAcquisitionStats> {
  return apiFetch<ApiAcquisitionStats>('/admin/stats', { signal })
}
