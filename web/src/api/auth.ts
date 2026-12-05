import { apiFetch } from './client'
import type { ApiLoginInput, ApiRegisterInput, ApiUser } from './types'

export function login(input: ApiLoginInput, signal?: AbortSignal): Promise<ApiUser> {
  return apiFetch<ApiUser>('/auth/login', { method: 'POST', json: input, signal })
}

export function logout(): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>('/auth/logout', { method: 'POST' })
}

export function currentUser(signal?: AbortSignal): Promise<ApiUser> {
  return apiFetch<ApiUser>('/auth/me', { signal })
}

export function register(input: ApiRegisterInput, signal?: AbortSignal): Promise<ApiUser> {
  return apiFetch<ApiUser>('/auth/register', { method: 'POST', json: input, signal })
}
