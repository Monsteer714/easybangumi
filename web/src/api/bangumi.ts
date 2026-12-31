import { apiFetch } from './client'
import type {
  ApiBangumiRetryResult,
  ApiBangumiStartInput,
  ApiBangumiStartResult,
  ApiBangumiStatus,
} from './types'

export function startBangumi(
  input: ApiBangumiStartInput,
  signal?: AbortSignal,
): Promise<ApiBangumiStartResult> {
  return apiFetch<ApiBangumiStartResult>('/auth/bangumi/start', {
    method: 'POST',
    json: input,
    signal,
  })
}

export function getBangumiStatus(signal?: AbortSignal): Promise<ApiBangumiStatus> {
  return apiFetch<ApiBangumiStatus>('/auth/bangumi/status', { signal })
}

export function unbindBangumi(): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>('/auth/bangumi/unbind', { method: 'POST' })
}

export function retryBangumi(): Promise<ApiBangumiRetryResult> {
  return apiFetch<ApiBangumiRetryResult>('/auth/bangumi/retry', { method: 'POST' })
}
