import { Injectable, Optional } from '@nestjs/common'
import { env } from '../common/env'

const DEFAULT_BASE_URL = 'https://api.bgm.tv'
const DEFAULT_MIN_INTERVAL_MS = 1_100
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
}

export class BangumiError extends Error {
  readonly code: BangumiErrorCode
  readonly status?: number

  constructor(code: BangumiErrorCode, message: string, options: BangumiErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'BangumiError'
    this.code = code
    this.status = options.status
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
  constructor(message: string) {
    super('RATE_LIMITED', message, { status: 429 })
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
}

interface RequestSpec {
  method: 'GET' | 'POST'
  body?: string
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
  return (
    error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
  )
}

function assertSubjectId(id: number): void {
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    throw new BangumiError('INVALID_ID', 'Bangumi subject id must be a positive integer')
  }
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
  private readonly minIntervalMs: number
  private readonly timeoutMs: number
  private readonly retries: number
  private readonly cacheTtlMs: number
  private lastRequestStartedAt = Number.NEGATIVE_INFINITY
  private readonly cache = new Map<string, CacheEntry>()
  private queue: Promise<void> = Promise.resolve()

  constructor(@Optional() options: BangumiClientOptions = {}) {
    const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
    let parsedBase: URL
    try {
      parsedBase = new URL(baseUrl)
    } catch (error) {
      throw new BangumiError('CONFIG', 'Invalid Bangumi API base URL', { cause: error })
    }
    const localHttp =
      parsedBase.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '::1'].includes(parsedBase.hostname)
    if (parsedBase.protocol !== 'https:' && !localHttp) {
      throw new BangumiError('CONFIG', 'Bangumi API base URL must use HTTPS')
    }
    if (parsedBase.username || parsedBase.password) {
      throw new BangumiError('CONFIG', 'Bangumi API base URL must not contain credentials')
    }

    this.baseUrl = baseUrl
    this.userAgent = options.userAgent ?? env.BANGUMI_USER_AGENT
    this.fetchImpl = options.fetchImpl ?? fetch
    this.sleep =
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    this.now = options.now ?? (() => Date.now())
    this.minIntervalMs = Math.max(
      0,
      Math.trunc(options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS),
    )
    this.timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
    this.retries = Math.max(0, Math.trunc(options.retries ?? DEFAULT_RETRIES))
    this.cacheTtlMs = Math.max(0, Math.trunc(options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS))
  }

  async getSubject(id: number): Promise<BangumiSubject> {
    assertSubjectId(id)
    const payload = await this.requestJson<unknown>(
      `/v0/subjects/${id}`,
      { method: 'GET' },
      `subject:${id}`,
    )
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
    let total = 0

    for (let page = 0; page < EPISODE_MAX_PAGES; page += 1) {
      const offset = page * EPISODE_PAGE_LIMIT
      const payload = await this.requestJson<unknown>(
        `/v0/episodes?subject_id=${subjectId}&type=0&limit=${EPISODE_PAGE_LIMIT}&offset=${offset}`,
        { method: 'GET' },
        `episodes:${subjectId}:${offset}`,
      )
      if (!isRecord(payload) || !Array.isArray(payload.data)) {
        throw new BangumiError('PARSE', `Unexpected Bangumi episode payload for ${subjectId}`)
      }

      for (const raw of payload.data) {
        if (!isRecord(raw)) continue
        const episode = normalizeEpisode(raw)
        if (episode) episodes.set(episode.id, episode)
      }

      total = typeof payload.total === 'number' && payload.total > 0 ? payload.total : 0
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
    const payload = await this.requestJson<unknown>(
      `/v0/search/subjects?limit=${safeLimit}`,
      {
        method: 'POST',
        body: JSON.stringify({ keyword: term, filter: { type: [2] } }),
      },
      `search:${term.toLowerCase()}:${safeLimit}`,
    )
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

  clearCache(): void {
    this.cache.clear()
  }

  private requestJson<T>(path: string, spec: RequestSpec, cacheKey: string): Promise<T> {
    const cached = this.readCache<T>(cacheKey)
    if (cached.found) return Promise.resolve(cached.value)

    return this.enqueue(async () => {
      const afterWait = this.readCache<T>(cacheKey)
      if (afterWait.found) return afterWait.value

      const value = await this.performRequest<T>(path, spec)
      this.writeCache(cacheKey, value)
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

  private async performRequest<T>(path: string, spec: RequestSpec): Promise<T> {
    const url = new URL(path, `${this.baseUrl}/`)
    let attempt = 0

    for (;;) {
      await this.waitForRateSlot()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      timer.unref()

      try {
        const response = await this.fetchImpl(url.toString(), {
          method: spec.method,
          headers: {
            'User-Agent': this.userAgent,
            Accept: 'application/json',
            ...(spec.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: spec.body,
          signal: controller.signal,
          redirect: 'error',
        })

        if (response.ok) {
          try {
            return (await response.json()) as T
          } catch (error) {
            throw new BangumiError('PARSE', `Invalid JSON from Bangumi ${url.pathname}`, {
              cause: error,
            })
          }
        }

        const retryable = response.status === 429 || response.status >= 500
        if (retryable && attempt < this.retries) {
          const delay = this.retryDelay(response, attempt)
          attempt += 1
          await this.sleep(delay)
          continue
        }

        if (response.status === 404) {
          throw new BangumiNotFoundError(`Bangumi resource not found: ${url.pathname}`)
        }
        if (response.status === 429) {
          throw new BangumiRateLimitError(`Bangumi API rate limit exhausted: ${url.pathname}`)
        }
        throw new BangumiHttpError(
          response.status,
          `Bangumi API responded ${response.status} for ${url.pathname}`,
        )
      } catch (error) {
        if (error instanceof BangumiError) throw error
        if (isAbortError(error)) {
          throw new BangumiError(
            'TIMEOUT',
            `Bangumi request timed out after ${this.timeoutMs}ms`,
            { cause: error },
          )
        }
        throw new BangumiError('NETWORK', `Bangumi request failed: ${url.pathname}`, {
          cause: error,
        })
      } finally {
        clearTimeout(timer)
      }
    }
  }

  private async waitForRateSlot(): Promise<void> {
    const elapsed = this.now() - this.lastRequestStartedAt
    const wait = this.minIntervalMs - elapsed
    if (wait > 0) await this.sleep(wait)
    this.lastRequestStartedAt = this.now()
  }

  private retryDelay(response: Response, attempt: number): number {
    const retryAfter = response.headers.get('retry-after')
    if (retryAfter) {
      const seconds = Number(retryAfter)
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(30_000, Math.round(seconds * 1_000))
      }
      const timestamp = Date.parse(retryAfter)
      if (!Number.isNaN(timestamp)) {
        return Math.min(30_000, Math.max(0, timestamp - this.now()))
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
