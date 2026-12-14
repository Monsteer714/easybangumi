import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  currentUser,
  login as loginRequest,
  logout as logoutRequest,
  register as registerRequest,
} from '../api/auth'
import { ApiError } from '../api/client'
import type { ApiLoginInput, ApiRegisterInput, ApiUser } from '../api/types'

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous' | 'unavailable'

interface AuthContextValue {
  user: ApiUser | null
  status: AuthStatus
  error: string | null
  login: (input: ApiLoginInput, signal?: AbortSignal) => Promise<ApiUser>
  register: (input: ApiRegisterInput, signal?: AbortSignal) => Promise<ApiUser>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

function assertApiUser(value: unknown): ApiUser {
  if (!value || typeof value !== 'object') throw new Error('Invalid auth response')
  const user = value as Partial<ApiUser>
  if (
    typeof user.id !== 'string' ||
    typeof user.username !== 'string' ||
    typeof user.name !== 'string' ||
    (user.role !== 'ADMIN' && user.role !== 'MEMBER')
  ) {
    throw new Error('Invalid auth response')
  }
  return { id: user.id, username: user.username, name: user.name, role: user.role }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<ApiUser | null>(null)
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)

  const refresh = useCallback(async () => {
    const id = ++requestId.current
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 5_000)
    try {
      const current = assertApiUser(await currentUser(controller.signal))
      if (id !== requestId.current) return
      setUser(current)
      setStatus('authenticated')
      setError(null)
    } catch (reason) {
      if (id !== requestId.current) return
      setUser(null)
      if (reason instanceof ApiError && reason.status === 401) {
        setStatus('anonymous')
        setError(null)
      } else {
        setStatus('unavailable')
        setError(reason instanceof Error ? reason.message : 'API unavailable')
      }
    } finally {
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (active) void refresh()
    })
    return () => {
      active = false
      requestId.current += 1
    }
  }, [refresh])

  const login = useCallback(async (input: ApiLoginInput, signal?: AbortSignal) => {
    const current = assertApiUser(await loginRequest(input, signal))
    requestId.current += 1
    setUser(current)
    setStatus('authenticated')
    setError(null)
    return current
  }, [])

  const register = useCallback(async (input: ApiRegisterInput, signal?: AbortSignal) => {
    const current = assertApiUser(await registerRequest(input, signal))
    requestId.current += 1
    setUser(current)
    setStatus('authenticated')
    setError(null)
    return current
  }, [])

  const logout = useCallback(async () => {
    requestId.current += 1
    setUser(null)
    setStatus('anonymous')
    setError(null)
    await logoutRequest()
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({ user, status, error, login, register, logout, refresh }),
    [user, status, error, login, register, logout, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside AuthProvider')
  return value
}
