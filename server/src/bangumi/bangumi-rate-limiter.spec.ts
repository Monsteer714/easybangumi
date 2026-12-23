import { describe, expect, it, vi } from 'vitest'
import {
  LocalBangumiRateLimiter,
  RedisBangumiRateLimiter,
  type RedisRateLimiterClient,
} from './bangumi-rate-limiter'

describe('LocalBangumiRateLimiter', () => {
  it('enforces the minimum interval and local cooldown', async () => {
    let clock = 0
    const sleep = vi.fn(async (ms: number) => {
      clock += ms
    })
    const limiter = new LocalBangumiRateLimiter({
      minIntervalMs: 1_000,
      sleep,
      now: () => clock,
    })

    await limiter.acquire()
    await limiter.acquire()
    await limiter.recordCooldown(500)
    await limiter.acquire()

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 500, 500])
  })

  it('caps cooldown durations', async () => {
    let clock = 0
    const sleep = vi.fn(async (ms: number) => {
      clock += ms
    })
    const limiter = new LocalBangumiRateLimiter({
      minIntervalMs: 0,
      sleep,
      now: () => clock,
    })

    await limiter.recordCooldown(10_000_000)
    await limiter.acquire()

    expect(sleep).toHaveBeenCalledWith(30_000)
  })

  it('supports the default sleep and ignores invalid cooldown values', async () => {
    const limiter = new LocalBangumiRateLimiter({ minIntervalMs: 1 })
    await limiter.acquire()
    await limiter.acquire()
    await limiter.recordCooldown(0)
    await limiter.recordCooldown(Number.NaN)
  })

  it('recovers the local queue after a sleep failure', async () => {
    let calls = 0
    const sleep = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('sleep failed')
    })
    const limiter = new LocalBangumiRateLimiter({
      minIntervalMs: 100,
      sleep,
      now: () => 0,
    })

    await limiter.acquire()
    await expect(limiter.acquire()).rejects.toThrow('sleep failed')
    await limiter.acquire()
    expect(sleep).toHaveBeenCalledTimes(2)
  })
})

describe('RedisBangumiRateLimiter', () => {
  it('uses the Redis result to wait and acquire', async () => {
    const evalMock = vi
      .fn()
      .mockResolvedValueOnce(250)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(100)
    const redis = {
      status: 'ready',
      eval: evalMock,
      connect: vi.fn(async () => undefined),
      quit: vi.fn(async () => undefined),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const sleep = vi.fn(async () => undefined)
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis,
      minIntervalMs: 250,
      sleep,
      now: () => 0,
      logger: { warn: vi.fn() },
    })

    await limiter.acquire()
    await limiter.recordCooldown(100)

    expect(sleep).toHaveBeenCalledWith(250)
    expect(evalMock).toHaveBeenCalledTimes(3)
    expect(evalMock.mock.calls[0]?.slice(0, 3)).toEqual([
      expect.stringContaining('redis.call'),
      2,
      'ratelimit:bangumi:global',
    ])
    expect(evalMock.mock.calls[2]?.slice(0, 3)).toEqual([
      expect.stringContaining('redis.call'),
      1,
      'ratelimit:bangumi:cooldown',
    ])
    await limiter.onModuleDestroy()
    await limiter.recordCooldown(0)
  })

  it('caps Redis cooldown waits to the maximum duration', async () => {
    const evalMock = vi.fn().mockResolvedValueOnce(10_000_000).mockResolvedValueOnce(0)
    const redis = {
      status: 'ready',
      eval: evalMock,
      connect: vi.fn(async () => undefined),
      quit: vi.fn(async () => undefined),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const sleep = vi.fn(async () => undefined)
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis,
      minIntervalMs: 100,
      sleep,
      now: () => 0,
      logger: { warn: vi.fn() },
    })

    await limiter.acquire()

    expect(sleep).toHaveBeenCalledWith(30_000)
    expect(evalMock).toHaveBeenCalledTimes(2)
  })

  it('falls back to conservative local pacing when Redis fails', async () => {
    let clock = 0
    const sleep = vi.fn(async (ms: number) => {
      clock += ms
    })
    const redis = {
      status: 'ready',
      eval: vi.fn(async () => {
        throw new Error('redis down')
      }),
      connect: vi.fn(async () => undefined),
      quit: vi.fn(async () => undefined),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const warn = vi.fn()
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis,
      minIntervalMs: 1_000,
      sleep,
      now: () => clock,
      logger: { warn },
    })

    await limiter.acquire()
    await limiter.acquire()

    expect(sleep).toHaveBeenCalledWith(1_000)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('local pacing')
  })

  it('connects a waiting Redis client for acquire and cooldown', async () => {
    const redis = {
      status: 'wait',
      eval: vi.fn(async () => 0),
      connect: vi.fn(async () => {
        redis.status = 'ready'
      }),
      quit: vi.fn(async () => undefined),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis,
      minIntervalMs: 100,
      sleep: vi.fn(async () => undefined),
      now: () => 0,
      logger: { warn: vi.fn() },
    })
    await limiter.acquire()
    redis.status = 'wait'
    await limiter.recordCooldown(100)

    expect(redis.connect).toHaveBeenCalledTimes(2)
    expect(redis.eval).toHaveBeenLastCalledWith(
      expect.stringContaining('PTTL'),
      1,
      'ratelimit:bangumi:cooldown',
      '100',
    )
  })

  it('falls back when Redis is not ready or returns invalid waits', async () => {
    const notReady = {
      status: 'connecting',
      eval: vi.fn(),
      connect: vi.fn(),
      quit: vi.fn(),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const warn = vi.fn()
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis: notReady,
      minIntervalMs: 100,
      sleep: vi.fn(async () => undefined),
      now: () => 0,
      logger: { warn },
    })
    await limiter.acquire()
    await limiter.recordCooldown(100)
    expect(warn).toHaveBeenCalled()

    const invalidWait = {
      status: 'ready',
      eval: vi.fn(async () => 'invalid'),
      connect: vi.fn(),
      quit: vi.fn(),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const limiter2 = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis: invalidWait,
      minIntervalMs: 100,
      sleep: vi.fn(async () => undefined),
      now: () => 0,
      logger: { warn: vi.fn() },
    })
    await limiter2.acquire()
    expect(invalidWait.eval).toHaveBeenCalled()
  })

  it('times out hung Redis commands and falls back locally', async () => {
    const redis = {
      status: 'ready',
      eval: vi.fn(() => new Promise<never>(() => undefined)),
      connect: vi.fn(),
      quit: vi.fn(),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const warn = vi.fn()
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis,
      minIntervalMs: 100,
      commandTimeoutMs: 5,
      sleep: vi.fn(async () => undefined),
      now: () => 0,
      logger: { warn },
    })
    await limiter.acquire()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out'))
  })

  it('constructs a lazy local Redis client and handles owned shutdown failures', async () => {
    const real = new RedisBangumiRateLimiter({ redisUrl: 'redis://127.0.0.1:6379/15' })
    expect(real).toBeInstanceOf(RedisBangumiRateLimiter)

    const redis = {
      status: 'ready',
      eval: vi.fn(async () => 0),
      connect: vi.fn(),
      quit: vi.fn(async () => {
        throw new Error('quit failed')
      }),
      on: vi.fn(),
    } as unknown as RedisRateLimiterClient
    const limiter = new RedisBangumiRateLimiter({
      redisUrl: 'redis://unused',
      redis,
      ownsRedis: true,
      logger: { warn: vi.fn() },
    })
    await limiter.onModuleDestroy()
    expect(redis.quit).toHaveBeenCalled()
  })
})
