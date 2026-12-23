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
})
