import { apiFetch } from './client'
import type { ApiLoginInput, ApiRegisterInput, ApiUser } from './types'

export function login(input: ApiLoginInput): Promise<ApiUser> {
  return apiFetch<ApiUser>('/auth/login', { method: 'POST', json: input })
}

export function logout(): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>('/auth/logout', { method: 'POST' })
}

export function currentUser(): Promise<ApiUser> {
  return apiFetch<ApiUser>('/auth/me')
}

export function register(input: ApiRegisterInput): Promise<ApiUser> {
  return apiFetch<ApiUser>('/auth/register', { method: 'POST', json: input })
}
