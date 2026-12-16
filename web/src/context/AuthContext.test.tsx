import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type { ApiAuthConfig } from '../api/types'
import { AuthProvider, useAuth } from './AuthContext'

const api = vi.hoisted(() => ({
  authConfig: vi.fn(),
  currentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  register: vi.fn(),
}))

vi.mock('../api/auth', () => api)

const productionConfig: ApiAuthConfig = {
  mode: 'production',
  registrationEnabled: true,
  inviteCreationEnabled: true,
  passwordChangeEnabled: true,
}

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>
}

beforeEach(() => {
  api.authConfig.mockReset()
  api.currentUser.mockReset()
  api.currentUser.mockRejectedValue(new ApiError(401, 'Authentication required', null))
  api.login.mockReset()
  api.logout.mockReset()
  api.register.mockReset()
})

describe('AuthProvider capabilities', () => {
  it('loads the public auth config without requiring an authenticated session', async () => {
    api.authConfig.mockResolvedValue({
      mode: 'local',
      registrationEnabled: false,
      inviteCreationEnabled: false,
      passwordChangeEnabled: false,
    })

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(result.current.config.mode).toBe('local'))
    expect(result.current.config).toEqual({
      mode: 'local',
      registrationEnabled: false,
      inviteCreationEnabled: false,
      passwordChangeEnabled: false,
    })
    expect(result.current.status).toBe('anonymous')
    expect(api.authConfig).toHaveBeenCalledTimes(1)
  })

  it('keeps production capability defaults when the config request fails', async () => {
    api.authConfig.mockRejectedValue(new Error('network down'))

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(api.authConfig).toHaveBeenCalledTimes(1))
    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.config).toEqual(productionConfig)
  })

  it('ignores malformed config payloads and keeps production defaults', async () => {
    api.authConfig.mockResolvedValue({
      mode: 'local',
      registrationEnabled: 'yes',
      inviteCreationEnabled: false,
      passwordChangeEnabled: false,
    })

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(api.authConfig).toHaveBeenCalledTimes(1))
    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.config).toEqual(productionConfig)
  })
})
