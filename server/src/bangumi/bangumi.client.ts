import { Injectable, Optional } from '@nestjs/common'
import { env } from '../common/env'
import { normalizeBangumiEndpointUrl, normalizeBangumiRedirectUri } from './bangumi.config'
import {
  LocalBangumiRateLimiter,
  MAX_BANGUMI_COOLDOWN_MS,
  type BangumiRateLimiter,
} from './bangumi-rate-limiter'

const DEFAULT_BASE_URL = 'https://api.bgm.tv'
const DEFAULT_TIMEOUT_MS = env.BANGUMI_TIMEOUT_MS
const DEFAULT_RETRIES = 2
const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const EPISODE_PAGE_LIMIT = 100
const EPISODE_MAX_PAGES = 20

export type BangumiErrorCode =
  | 'CONFIG'
  | 'INVALID_ID'
  | 'INVALID_KEYWORD'
  | 'HTTP'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'PARSE'

interface BangumiErrorOptions {
  status?: number
  cause?: unknown
  retryAfterMs?: number
}

export class BangumiError extends Error {
  readonly code: BangumiErrorCode
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(code: BangumiErrorCode, message: string, options: BangumiErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'BangumiError'
    this.code = code
    this.status = options.status
    this.retryAfterMs = options.retryAfterMs
  }
}

export class BangumiHttpError extends BangumiError {
  constructor(status: number, message: string) {
    super('HTTP', message, { status })
    this.name = 'BangumiHttpError'
  }
}

export class BangumiNotFoundError extends BangumiError {
  constructor(message: string) {
    super('NOT_FOUND', message, { status: 404 })
    this.name = 'BangumiNotFoundError'
  }
}

export class BangumiRateLimitError extends BangumiError {
  constructor(message: string, retryAfterMs?: number) {
    super('RATE_LIMITED', message, { status: 429, retryAfterMs })
    this.name = 'BangumiRateLimitError'
  }
}

export interface BangumiImages {
  large?: string
  common?: string
  medium?: string
  small?: string
  grid?: string
}

export interface BangumiRating {
  rank?: number
  total?: number
  count?: Record<string, number>
  score?: number
}

export interface BangumiInfoboxEntry {
  key: string
  value: unknown
}

export interface BangumiSubject {
  id: number
  type?: number
  name: string
  name_cn?: string
  summary?: string
  date?: string | null
  platform?: string | null
  eps?: number
  total_episodes?: number
  images?: BangumiImages | null
  rating?: BangumiRating | null
  collection?: Record<string, number> | null
  tags?: Array<{ name: string; count: number }> | null
  infobox?: BangumiInfoboxEntry[] | null
}

export interface BangumiEpisode {
  id: number
  type?: number
  name?: string
  name_cn?: string
  sort?: number
  ep?: number
  airdate?: string
  duration?: string
  desc?: string
  comment?: number
}

export interface BangumiSubjectSearchResult {
  id: number
  name: string
  name_cn?: string
  date?: string
  eps?: number
  images?: BangumiImages | null
  rating?: BangumiRating | null
}

export interface BangumiClientOptions {
  baseUrl?: string
  userAgent?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  minIntervalMs?: number
  timeoutMs?: number
  retries?: number
  cacheTtlMs?: number
  rateLimiter?: BangumiRateLimiter
}

export type BangumiHttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT'

export type BangumiRequestBody = { json: unknown } | { form: URLSearchParams }

export interface BangumiRequestSpec {
  method: BangumiHttpMethod
  path: string
  baseUrl?: string
  accessToken?: string
  cacheKey?: string | false
  retries?: number
  body?: BangumiRequestBody
  expect?: 'json' | 'empty'
}

export type BangumiCollectionType = 1 | 2 | 3

export interface BangumiAuthorizeUrlInput {
  clientId: string
  redirectUri: string
  authorizeUrl: string
  state: string
}

export interface BangumiAuthorizationCodeInput {
  code: string
  clientId: string
  clientSecret: string
  redirectUri: string
  tokenUrl: string
}

export interface BangumiRefreshTokenInput {
  refreshToken: string
  clientId: string
  clientSecret: string
  tokenUrl: string
}

export interface BangumiTokenResponse {
  accessToken: string
  refreshToken?: string
  expiresInSec?: number
  tokenType?: string
}

export interface BangumiCurrentUser {
  id: number
  username: string
  nickname?: string
}

export interface BangumiUpsertCollectionInput {
  subjectId: number
  type: BangumiCollectionType
  accessToken: string
}

export interface BangumiEpisodeWatchedInput {
  subjectId: number
  episodeId: number
  accessToken: string
}

interface CacheEntry {
  expiresAt: number
  value: unknown
}

type CacheLookup<T> = { found: true; value: T } | { found: false }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

function validateBaseUrl(raw: string, label: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch (error) {
    throw new BangumiError('CONFIG', `Invalid ${label}`, { cause: error })
  }
  const localHttp =
    parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !localHttp) {
    throw new BangumiError('CONFIG', `${label} must use HTTPS`)
  }
  if (parsed.username || parsed.password) {
    throw new BangumiError('CONFIG', `${label} must not contain credentials`)
  }
  return raw.replace(/\/+$/, '')
}

function parseRetryAfterMs(response: Response, now: () => number): number | null {
  const retryAfter = response.headers.get('retry-after')?.trim()
  if (!retryAfter) return null
  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds)) {
    if (seconds <= 0) return 0
    return Math.min(MAX_BANGUMI_COOLDOWN_MS, Math.round(seconds * 1_000))
  }
  const timestamp = Date.parse(retryAfter)
  if (Number.isNaN(timestamp)) return null
  return Math.min(MAX_BANGUMI_COOLDOWN_MS, Math.max(0, timestamp - now()))
}

function assertPositiveId(id: number, label: string): void {
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    throw new BangumiError('INVALID_ID', `${label} must be a positive integer`)
  }
}

function assertSubjectId(id: number): void {
  assertPositiveId(id, 'Bangumi subject id')
}

function assertCollectionType(type: number): asserts type is BangumiCollectionType {
  if (type !== 1 && type !== 2 && type !== 3) {
    throw new BangumiError('CONFIG', 'Bangumi collection type must be 1, 2, or 3')
  }
}

function requireText(value: string, message: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new BangumiError('CONFIG', message)
  return trimmed
}

function requireAccessToken(accessToken: string): string {
  return requireText(accessToken, 'Bangumi access token is required')
}

function toConfigError(error: unknown, fallback: string): BangumiError {
  return new BangumiError('CONFIG', error instanceof Error ? error.message : fallback, {
    cause: error,
  })
}

function resolveTokenEndpoint(tokenUrl: string): { baseUrl: string; path: string } {
  let normalized: string
  try {
    normalized = normalizeBangumiEndpointUrl(tokenUrl, 'Bangumi OAuth token URL')
  } catch (error) {
    throw toConfigError(error, 'Invalid Bangumi OAuth token URL')
  }
  const url = new URL(normalized)
  return { baseUrl: url.origin, path: url.pathname || '/' }
}

function normalizeTokenResponse(raw: unknown): BangumiTokenResponse {
  if (!isRecord(raw)) {
    throw new BangumiError('PARSE', 'Unexpected Bangumi OAuth token response')
  }
  const accessToken = raw.access_token
  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new BangumiError('PARSE', 'Bangumi OAuth token response is missing access_token')
  }
  const result: BangumiTokenResponse = { accessToken: accessToken.trim() }
  if (raw.refresh_token !== undefined && raw.refresh_token !== null) {
    if (typeof raw.refresh_token !== 'string' || raw.refresh_token.trim().length === 0) {
      throw new BangumiError('PARSE', 'Bangumi OAuth token response has an invalid refresh_token')
    }
    result.refreshToken = raw.refresh_token.trim()
  }
  if (raw.expires_in !== undefined && raw.expires_in !== null) {
    if (
      typeof raw.expires_in !== 'number' ||
      !Number.isFinite(raw.expires_in) ||
      raw.expires_in <= 0
    ) {
      throw new BangumiError('PARSE', 'Bangumi OAuth token response has an invalid expires_in')
    }
    result.expiresInSec = Math.trunc(raw.expires_in)
  }
  if (raw.token_type !== undefined && raw.token_type !== null) {
    if (typeof raw.token_type !== 'string' || raw.token_type.trim().length === 0) {
      throw new BangumiError('PARSE', 'Bangumi OAuth token response has an invalid token_type')
    }
    result.tokenType = raw.token_type.trim()
  }
  return result
}

function normalizeEpisode(raw: Record<string, unknown>): BangumiEpisode | null {
  if (typeof raw.id !== 'number' || !Number.isFinite(raw.id)) return null
  return {
    id: raw.id,
    type: typeof raw.type === 'number' ? raw.type : undefined,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    name_cn: typeof raw.name_cn === 'string' ? raw.name_cn : undefined,
    sort: typeof raw.sort === 'number' ? raw.sort : undefined,
    ep: typeof raw.ep === 'number' ? raw.ep : undefined,
    airdate: typeof raw.airdate === 'string' ? raw.airdate : undefined,
    duration: typeof raw.duration === 'string' ? raw.duration : undefined,
    desc: typeof raw.desc === 'string' ? raw.desc : undefined,
    comment: typeof raw.comment === 'number' ? raw.comment : undefined,
  }
}

function normalizeSearchResult(raw: Record<string, unknown>): BangumiSubjectSearchResult | null {
  if (typeof raw.id !== 'number' || !Number.isFinite(raw.id)) return null
  if (typeof raw.name !== 'string' || raw.name.trim() === '') return null
  return {
    id: raw.id,
    name: raw.name,
    name_cn: typeof raw.name_cn === 'string' ? raw.name_cn : undefined,
    date: typeof raw.date === 'string' ? raw.date : undefined,
    eps: typeof raw.eps === 'number' ? raw.eps : undefined,
    images: isRecord(raw.images) ? (raw.images as BangumiImages) : null,
    rating: isRecord(raw.rating) ? (raw.rating as BangumiRating) : null,
  }
}

/**
 * Small Bangumi v0 HTTP client with a serialized request queue, a hard
 * minimum interval between outbound requests, retries for transient failures,
 * a per-request timeout, and an in-memory response cache.
 *
 * Only fixed API paths are requested. Callers can pass numeric subject ids and
 * a search keyword, never an arbitrary URL.
 */
@Injectable()
export class BangumiClient {
  private readonly baseUrl: string
  private readonly userAgent: string
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly rateLimiter: BangumiRateLimiter
  private readonly timeoutMs: number
  private readonly retries: number
  private readonly cacheTtlMs: number
  private readonly cache = new Map<string, CacheEntry>()
  private queue: Promise<void> = Promise.resolve()

  constructor(@Optional() options: BangumiClientOptions = {}) {
    this.baseUrl = validateBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL, 'Bangumi API base URL')
    this.userAgent = options.userAgent ?? env.BANGUMI_USER_AGENT
    this.fetchImpl = options.fetchImpl ?? fetch
    this.sleep =
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    this.now = options.now ?? (() => Date.now())
    this.rateLimiter =
      options.rateLimiter ??
      new LocalBangumiRateLimiter({
        minIntervalMs: options.minIntervalMs,
        sleep: this.sleep,
        now: this.now,
      })
    this.timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
    this.retries = Math.max(0, Math.trunc(options.retries ?? DEFAULT_RETRIES))
    this.cacheTtlMs = Math.max(0, Math.trunc(options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS))
  }

  async getSubject(id: number): Promise<BangumiSubject> {
    assertSubjectId(id)
    const payload = await this.request<unknown>({
      method: 'GET',
      path: `/v0/subjects/${id}`,
      cacheKey: `subject:${id}`,
    })
    if (
      !isRecord(payload) ||
      typeof payload.id !== 'number' ||
      payload.id !== id ||
      typeof payload.name !== 'string' ||
      payload.name.trim() === ''
    ) {
      throw new BangumiError('PARSE', `Unexpected Bangumi subject payload for ${id}`)
    }
    return payload as unknown as BangumiSubject
  }

  async getEpisodes(subjectId: number): Promise<BangumiEpisode[]> {
    assertSubjectId(subjectId)
    const episodes = new Map<number, BangumiEpisode>()

    for (let page = 0; page < EPISODE_MAX_PAGES; page += 1) {
      const offset = page * EPISODE_PAGE_LIMIT
      const payload = await this.request<unknown>({
        method: 'GET',
        path: `/v0/episodes?subject_id=${subjectId}&type=0&limit=${EPISODE_PAGE_LIMIT}&offset=${offset}`,
        cacheKey: `episodes:${subjectId}:${offset}`,
      })
      if (!isRecord(payload) || !Array.isArray(payload.data)) {
        throw new BangumiError('PARSE', `Unexpected Bangumi episode payload for ${subjectId}`)
      }

      for (const raw of payload.data) {
        if (!isRecord(raw)) continue
        const episode = normalizeEpisode(raw)
        if (episode) episodes.set(episode.id, episode)
      }

      const total = typeof payload.total === 'number' && payload.total > 0 ? payload.total : 0
      if (payload.data.length === 0 || total === 0 || episodes.size >= total) break
    }

    return [...episodes.values()]
  }

  async searchSubjects(keyword: string, limit = 10): Promise<BangumiSubjectSearchResult[]> {
    const term = keyword.trim()
    if (term.length === 0 || term.length > 100) {
      throw new BangumiError(
        'INVALID_KEYWORD',
        'Bangumi search keyword must contain between 1 and 100 characters',
      )
    }
    const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit) || 10))
    const payload = await this.request<unknown>({
      method: 'POST',
      path: `/v0/search/subjects?limit=${safeLimit}`,
      body: { json: { keyword: term, filter: { type: [2] } } },
      cacheKey: `search:${term.toLowerCase()}:${safeLimit}`,
    })
    if (!isRecord(payload) || !Array.isArray(payload.data)) {
      throw new BangumiError('PARSE', 'Unexpected Bangumi search payload')
    }

    const results: BangumiSubjectSearchResult[] = []
    for (const raw of payload.data) {
      if (!isRecord(raw)) continue
      const result = normalizeSearchResult(raw)
      if (result) results.push(result)
    }
    return results.slice(0, safeLimit)
  }

  buildAuthorizeUrl(input: BangumiAuthorizeUrlInput): string {
    const clientId = requireText(input.clientId, 'Bangumi OAuth client id is required')
    const state = requireText(input.state, 'Bangumi OAuth state is required')
    let authorizeUrl: string
    let redirectUri: string
    try {
      authorizeUrl = normalizeBangumiEndpointUrl(input.authorizeUrl, 'Bangumi OAuth authorize URL')
      redirectUri = normalizeBangumiRedirectUri(input.redirectUri)
    } catch (error) {
      throw toConfigError(error, 'Invalid Bangumi OAuth configuration')
    }
    const url = new URL(authorizeUrl)
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    return url.toString()
  }

  async exchangeAuthorizationCode(
    input: BangumiAuthorizationCodeInput,
  ): Promise<BangumiTokenResponse> {
    const clientId = requireText(input.clientId, 'Bangumi OAuth client id is required')
    const clientSecret = requireText(input.clientSecret, 'Bangumi OAuth client secret is required')
    const code = requireText(input.code, 'Bangumi OAuth authorization code is required')
    let redirectUri: string
    try {
      redirectUri = normalizeBangumiRedirectUri(input.redirectUri)
    } catch (error) {
      throw toConfigError(error, 'Invalid Bangumi OAuth redirect URI')
    }
    const endpoint = resolveTokenEndpoint(input.tokenUrl)
    const payload = await this.request<unknown>({
      method: 'POST',
      baseUrl: endpoint.baseUrl,
      path: endpoint.path,
      body: {
        form: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      },
      cacheKey: false,
      retries: 0,
    })
    return normalizeTokenResponse(payload)
  }

  async refreshAccessToken(input: BangumiRefreshTokenInput): Promise<BangumiTokenResponse> {
    const clientId = requireText(input.clientId, 'Bangumi OAuth client id is required')
    const clientSecret = requireText(input.clientSecret, 'Bangumi OAuth client secret is required')
    const refreshToken = requireText(input.refreshToken, 'Bangumi refresh token is required')
    const endpoint = resolveTokenEndpoint(input.tokenUrl)
    const payload = await this.request<unknown>({
      method: 'POST',
      baseUrl: endpoint.baseUrl,
      path: endpoint.path,
      body: {
        form: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        }),
      },
      cacheKey: false,
      retries: 0,
    })
    return normalizeTokenResponse(payload)
  }

  async getCurrentUser(accessToken: string): Promise<BangumiCurrentUser> {
    const token = requireAccessToken(accessToken)
    const payload = await this.request<unknown>({
      method: 'GET',
      path: '/v0/me',
      accessToken: token,
      cacheKey: false,
      retries: 0,
    })
    if (
      !isRecord(payload) ||
      typeof payload.id !== 'number' ||
      !Number.isInteger(payload.id) ||
      payload.id <= 0 ||
      typeof payload.username !== 'string' ||
      payload.username.trim().length === 0
    ) {
      throw new BangumiError('PARSE', 'Unexpected Bangumi current-user payload')
    }
    const user: BangumiCurrentUser = {
      id: payload.id,
      username: payload.username.trim(),
    }
    if (typeof payload.nickname === 'string' && payload.nickname.trim().length > 0) {
      user.nickname = payload.nickname.trim()
    }
    return user
  }

  async upsertCollection(input: BangumiUpsertCollectionInput): Promise<void> {
    assertSubjectId(input.subjectId)
    assertCollectionType(input.type)
    const accessToken = requireAccessToken(input.accessToken)
    await this.request<void>({
      method: 'POST',
      path: `/v0/users/-/collections/${input.subjectId}`,
      accessToken,
      body: { json: { type: input.type } },
      expect: 'empty',
      cacheKey: false,
      retries: 0,
    })
  }

  async markEpisodeWatched(input: BangumiEpisodeWatchedInput): Promise<void> {
    assertSubjectId(input.subjectId)
    assertPositiveId(input.episodeId, 'Bangumi episode id')
    const accessToken = requireAccessToken(input.accessToken)
    await this.request<void>({
      method: 'PATCH',
      path: `/v0/users/-/collections/${input.subjectId}/episodes`,
      accessToken,
      body: { json: { episode_id: [input.episodeId], type: 2 } },
      expect: 'empty',
      cacheKey: false,
      retries: 0,
    })
  }

  clearCache(): void {
    this.cache.clear()
  }

  protected async request<T>(spec: BangumiRequestSpec): Promise<T> {
    const baseUrl =
      spec.baseUrl === undefined
        ? this.baseUrl
        : validateBaseUrl(spec.baseUrl, 'Bangumi request base URL')
    if (!spec.path.startsWith('/') || spec.path.startsWith('//') || spec.path.includes('\\')) {
      throw new BangumiError('CONFIG', 'Bangumi request path must be root-relative')
    }
    let url: URL
    try {
      url = new URL(spec.path, `${baseUrl}/`)
    } catch (error) {
      throw new BangumiError('CONFIG', 'Invalid Bangumi request URL', { cause: error })
    }
    if (url.origin !== new URL(baseUrl).origin) {
      throw new BangumiError('CONFIG', 'Bangumi request path resolved to a different origin')
    }
    const accessToken = spec.accessToken?.trim() || undefined
    const defaultOrigin = new URL(this.baseUrl).origin
    if (accessToken && url.origin !== defaultOrigin) {
      throw new BangumiError(
        'CONFIG',
        'Refusing to send a Bangumi access token to a different origin',
      )
    }
    const cacheKey = accessToken ? false : spec.cacheKey
    if (typeof cacheKey === 'string') {
      const cached = this.readCache<T>(cacheKey)
      if (cached.found) return Promise.resolve(cached.value)
    }

    return this.enqueue(async () => {
      if (typeof cacheKey === 'string') {
        const afterWait = this.readCache<T>(cacheKey)
        if (afterWait.found) return afterWait.value
      }

      const value = await this.performRequest<T>(url, accessToken, spec)
      if (typeof cacheKey === 'string') this.writeCache(cacheKey, value)
      return value
    })
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task)
    this.queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async performRequest<T>(
    url: URL,
    accessToken: string | undefined,
    spec: BangumiRequestSpec,
  ): Promise<T> {
    let attempt = 0
    const maxRetries = Math.max(0, Math.trunc(spec.retries ?? this.retries))
    const expectEmpty = spec.expect === 'empty'
    let body: string | undefined
    let contentType: string | undefined
    if (spec.body) {
      if ('json' in spec.body) {
        body = JSON.stringify(spec.body.json)
        contentType = 'application/json'
      } else {
        body = spec.body.form.toString()
        contentType = 'application/x-www-form-urlencoded'
      }
    }

    for (;;) {
      await this.rateLimiter.acquire()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      timer.unref()

      try {
        const headers: Record<string, string> = {
          'User-Agent': this.userAgent,
          Accept: 'application/json',
          ...(contentType === undefined ? {} : { 'Content-Type': contentType }),
          ...(accessToken === undefined ? {} : { Authorization: `Bearer ${accessToken}` }),
        }
        const response = await this.fetchImpl(url.toString(), {
          method: spec.method,
          headers,
          body,
          signal: controller.signal,
          redirect: 'error',
        })

        if (response.ok) {
          if (expectEmpty) {
            await response.body?.cancel().catch(() => undefined)
            return undefined as T
          }
          try {
            return (await response.json()) as T
          } catch (error) {
            throw new BangumiError('PARSE', `Invalid JSON from Bangumi ${url.pathname}`, {
              cause: error,
            })
          }
        }

        const retryAfterMs = parseRetryAfterMs(response, this.now)
        if (response.status === 429 && retryAfterMs !== null) {
          await this.rateLimiter.recordCooldown(retryAfterMs).catch(() => undefined)
        }
        const retryable = response.status === 429 || response.status >= 500
        if (retryable && attempt < maxRetries) {
          const delay = this.retryDelay(response, attempt)
          attempt += 1
          await this.sleep(delay)
          continue
        }

        if (response.status === 404) {
          throw new BangumiNotFoundError(`Bangumi resource not found: ${url.pathname}`)
        }
        if (response.status === 429) {
          throw new BangumiRateLimitError(
            `Bangumi API rate limit exhausted: ${url.pathname}`,
            retryAfterMs ?? undefined,
          )
        }
        throw new BangumiHttpError(
          response.status,
          `Bangumi API responded ${response.status} for ${url.pathname}`,
        )
      } catch (error) {
        if (error instanceof BangumiError) throw error
        if (isAbortError(error)) {
          throw new BangumiError('TIMEOUT', `Bangumi request timed out after ${this.timeoutMs}ms`, {
            cause: error,
          })
        }
        throw new BangumiError('NETWORK', `Bangumi request failed: ${url.pathname}`, {
          cause: error,
        })
      } finally {
        clearTimeout(timer)
      }
    }
  }

  private retryDelay(response: Response, attempt: number): number {
    const retryAfter = response.headers.get('retry-after')
    if (retryAfter) {
      const seconds = Number(retryAfter)
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(MAX_BANGUMI_COOLDOWN_MS, Math.round(seconds * 1_000))
      }
      const timestamp = Date.parse(retryAfter)
      if (!Number.isNaN(timestamp)) {
        return Math.min(MAX_BANGUMI_COOLDOWN_MS, Math.max(0, timestamp - this.now()))
      }
    }
    return Math.min(2_000, 250 * 2 ** attempt)
  }

  private readCache<T>(key: string): CacheLookup<T> {
    if (this.cacheTtlMs === 0) return { found: false }
    const entry = this.cache.get(key)
    if (!entry || entry.expiresAt <= this.now()) {
      if (entry) this.cache.delete(key)
      return { found: false }
    }
    return { found: true, value: entry.value as T }
  }

  private writeCache(key: string, value: unknown): void {
    if (this.cacheTtlMs === 0) return
    this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, value })
  }
}
