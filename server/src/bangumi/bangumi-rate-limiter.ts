import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import IORedis from 'ioredis'

export const BANGUMI_GLOBAL_RATE_LIMIT_KEY = 'ratelimit:bangumi:global'
export const BANGUMI_RATE_LIMIT_COOLDOWN_KEY = 'ratelimit:bangumi:cooldown'
export const BANGUMI_RATE_LIMITER = Symbol('BANGUMI_RATE_LIMITER')
export const DEFAULT_BANGUMI_MIN_INTERVAL_MS = 1_100
export const MAX_BANGUMI_COOLDOWN_MS = 30_000
const DEFAULT_CAPACITY = 1
const DEFAULT_COMMAND_TIMEOUT_MS = 1_000
const FALLBACK_WARNING_INTERVAL_MS = 60_000

export interface BangumiRateLimiter {
  acquire(): Promise<void>
  recordCooldown(retryAfterMs: number): Promise<void>
}

export interface LocalBangumiRateLimiterOptions {
  minIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class LocalBangumiRateLimiter implements BangumiRateLimiter {
  private readonly minIntervalMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private lastRequestStartedAt = Number.NEGATIVE_INFINITY
  private cooldownUntil = 0
  private queue: Promise<void> = Promise.resolve()

  constructor(options: LocalBangumiRateLimiterOptions = {}) {
    this.minIntervalMs = Math.max(
      0,
      Math.trunc(options.minIntervalMs ?? DEFAULT_BANGUMI_MIN_INTERVAL_MS),
    )
    this.sleep = options.sleep ?? defaultSleep
    this.now = options.now ?? (() => Date.now())
  }

  acquire(): Promise<void> {
    const run = async (): Promise<void> => {
      const now = this.now()
      const cooldownWait = this.cooldownUntil - now
      if (cooldownWait > 0) await this.sleep(cooldownWait)
      const elapsed = this.now() - this.lastRequestStartedAt
      const wait = this.minIntervalMs - elapsed
      if (wait > 0) await this.sleep(wait)
      this.lastRequestStartedAt = this.now()
    }
    const result = this.queue.then(run, run)
    this.queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async recordCooldown(retryAfterMs: number): Promise<void> {
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return
    const delayMs = Math.min(MAX_BANGUMI_COOLDOWN_MS, Math.ceil(retryAfterMs))
    this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + delayMs)
  }
}

const ACQUIRE_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local cooldown = redis.call('PTTL', KEYS[2])
if cooldown > 0 then
  return cooldown
end
local interval = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1])
local last = tonumber(state[2])
if tokens == nil then tokens = capacity end
if last == nil then last = now end
if now > last then
  tokens = math.min(capacity, tokens + (now - last) / interval)
end
if tokens >= 1 then
  tokens = tokens - 1
  redis.call('HSET', KEYS[1], 'tokens', string.format('%.6f', tokens), 'ts', tostring(now))
  redis.call('PEXPIRE', KEYS[1], ttl)
  return 0
end
local wait = math.ceil((1 - tokens) * interval)
redis.call('HSET', KEYS[1], 'tokens', string.format('%.6f', tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], ttl)
return wait
`

const COOLDOWN_SCRIPT = `
local ttl = tonumber(ARGV[1])
if ttl <= 0 then
  return 0
end
local current = redis.call('PTTL', KEYS[1])
if current < ttl then
  redis.call('SET', KEYS[1], '1', 'PX', ttl)
  return ttl
end
return current
`

export type RedisRateLimiterClient = Pick<IORedis, 'eval' | 'connect' | 'quit'> & {
  status: string
  on(event: 'error', handler: (error: Error) => void): unknown
}

export interface RedisBangumiRateLimiterOptions extends LocalBangumiRateLimiterOptions {
  redisUrl: string
  redis?: RedisRateLimiterClient
  capacity?: number
  key?: string
  cooldownKey?: string
  commandTimeoutMs?: number
  logger?: Pick<Logger, 'warn'>
  ownsRedis?: boolean
}

@Injectable()
export class RedisBangumiRateLimiter implements BangumiRateLimiter, OnModuleDestroy {
  private readonly logger: Pick<Logger, 'warn'>
  private readonly redis: RedisRateLimiterClient
  private readonly ownsRedis: boolean
  private readonly bucketKey: string
  private readonly cooldownKey: string
  private readonly minIntervalMs: number
  private readonly capacity: number
  private readonly commandTimeoutMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly fallback: LocalBangumiRateLimiter
  private readonly keyTtlMs: number
  private queue: Promise<void> = Promise.resolve()
  private lastFallbackWarningAt = Number.NEGATIVE_INFINITY

  constructor(options: RedisBangumiRateLimiterOptions) {
    this.minIntervalMs = Math.max(
      1,
      Math.trunc(options.minIntervalMs ?? DEFAULT_BANGUMI_MIN_INTERVAL_MS),
    )
    this.capacity = Math.max(1, Math.floor(options.capacity ?? DEFAULT_CAPACITY))
    this.bucketKey = options.key ?? BANGUMI_GLOBAL_RATE_LIMIT_KEY
    this.cooldownKey = options.cooldownKey ?? BANGUMI_RATE_LIMIT_COOLDOWN_KEY
    this.commandTimeoutMs = Math.max(
      1,
      Math.trunc(options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS),
    )
    this.sleep = options.sleep ?? defaultSleep
    this.now = options.now ?? (() => Date.now())
    this.logger = options.logger ?? new Logger(RedisBangumiRateLimiter.name)
    this.keyTtlMs = Math.max(60_000, Math.ceil(this.minIntervalMs * 100))
    this.fallback = new LocalBangumiRateLimiter({
      minIntervalMs: this.minIntervalMs,
      sleep: this.sleep,
      now: this.now,
    })

    if (options.redis) {
      this.redis = options.redis
      this.ownsRedis = options.ownsRedis ?? false
    } else {
      const client = new IORedis(options.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        enableOfflineQueue: false,
        connectTimeout: Math.min(this.commandTimeoutMs, 1_000),
      })
      client.on('error', (error) => {
        this.warnFallback(error)
      })
      this.redis = client
      this.ownsRedis = options.ownsRedis ?? true
    }
  }

  acquire(): Promise<void> {
    const run = async (): Promise<void> => {
      for (;;) {
        let waitMs: number
        try {
          waitMs = await this.withTimeout(this.acquireRedis())
        } catch (error) {
          this.warnFallback(error)
          await this.fallback.acquire()
          return
        }
        if (waitMs <= 0) return
        await this.sleep(Math.min(waitMs, MAX_BANGUMI_COOLDOWN_MS))
      }
    }
    const result = this.queue.then(run, run)
    this.queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async recordCooldown(retryAfterMs: number): Promise<void> {
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return
    const delayMs = Math.min(MAX_BANGUMI_COOLDOWN_MS, Math.ceil(retryAfterMs))
    await this.fallback.recordCooldown(delayMs)
    try {
      await this.withTimeout(this.recordRedisCooldown(delayMs))
    } catch (error) {
      this.warnFallback(error)
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.ownsRedis) return
    try {
      await this.redis.quit()
    } catch {
      // The connection may already be closed or reconnecting.
    }
  }

  private async acquireRedis(): Promise<number> {
    if (this.redis.status === 'wait') await this.redis.connect()
    if (this.redis.status !== 'ready') throw new Error('Redis rate limiter is not ready')
    const result = await this.redis.eval(
      ACQUIRE_SCRIPT,
      2,
      this.bucketKey,
      this.cooldownKey,
      String(this.minIntervalMs),
      String(this.capacity),
      String(this.keyTtlMs),
    )
    const waitMs = Number(result)
    if (!Number.isFinite(waitMs) || waitMs < 0) {
      throw new Error('Redis rate limiter returned an invalid wait')
    }
    return waitMs
  }

  private async recordRedisCooldown(delayMs: number): Promise<void> {
    if (this.redis.status === 'wait') await this.redis.connect()
    if (this.redis.status !== 'ready') throw new Error('Redis rate limiter is not ready')
    await this.redis.eval(COOLDOWN_SCRIPT, 1, this.cooldownKey, String(delayMs))
  }

  private async withTimeout<T>(task: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        task,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Redis rate limiter command timed out')),
            this.commandTimeoutMs,
          )
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private warnFallback(error: unknown): void {
    const now = this.now()
    if (now - this.lastFallbackWarningAt < FALLBACK_WARNING_INTERVAL_MS) return
    this.lastFallbackWarningAt = now
    const message = error instanceof Error ? error.message : String(error)
    this.logger.warn(`Bangumi Redis rate limiter unavailable; using local pacing: ${message}`)
  }
}
