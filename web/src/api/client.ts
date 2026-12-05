const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim()

/**
 * Same-origin `/api` by default. The dev server proxies it to the NestJS API;
 * production Caddy does the same. Set `VITE_API_BASE_URL` only when the
 * browser must talk to another origin directly.
 */
export const API_BASE = (
  configuredBase && configuredBase.length > 0 ? configuredBase : '/api'
).replace(/\/+$/, '')

export type QueryValue = string | number | boolean | null | undefined

export interface ApiRequestInit extends Omit<RequestInit, 'body'> {
  /** JSON request body. Do not pass a pre-serialized string. */
  json?: unknown
  query?: Record<string, QueryValue>
}

export class ApiError extends Error {
  readonly status: number
  readonly details: unknown

  constructor(status: number, message: string, details: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.details = details
  }
}

function messageFromBody(body: unknown, status: number): string {
  if (typeof body === 'string' && body.trim().length > 0) return body
  if (body && typeof body === 'object') {
    const message = (body as { message?: unknown }).message
    if (typeof message === 'string' && message.trim().length > 0) return message
    if (Array.isArray(message)) {
      const parts = message.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      )
      if (parts.length > 0) return parts.join('; ')
    }
  }
  return `Request failed with status ${status}`
}

function withQuery(path: string, query?: Record<string, QueryValue>): string {
  if (!query) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    params.set(key, String(value))
  }
  const suffix = params.toString()
  if (!suffix) return path
  return `${path}${path.includes('?') ? '&' : '?'}${suffix}`
}

/**
 * Typed JSON fetch for the EasyBangumi API.
 *
 * The session cookie is sent with every request; no token is stored in the
 * browser. The generic `T` is a boundary cast from `JSON.parse`, not runtime
 * validation. Keep controller response types in `types.ts` aligned with the
 * server.
 */
export async function apiFetch<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
  const { json, query, headers, ...init } = options
  const requestHeaders = new Headers(headers)
  if (!requestHeaders.has('Accept')) requestHeaders.set('Accept', 'application/json')
  if (json !== undefined && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json')
  }

  const response = await fetch(`${API_BASE}${withQuery(path, query)}`, {
    ...init,
    credentials: 'include',
    headers: requestHeaders,
    body: json === undefined ? undefined : JSON.stringify(json),
  })

  if (response.status === 204) return undefined as T

  const text = await response.text()
  let parsed: unknown = null
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }

  if (!response.ok) {
    throw new ApiError(response.status, messageFromBody(parsed, response.status), parsed)
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (!contentType.includes('application/json')) {
    throw new ApiError(response.status, 'API returned a non-JSON response', parsed)
  }

  return parsed as T
}
