import IORedis from 'ioredis'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  RedisBangumiRateLimiter,
  type RedisRateLimiterClient,
} from '../../src/bangumi/bangumi-rate-limiter'

let redisA: IORedis
let redisB: IORedis

beforeAll(async () => {
  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) throw new Error('Integration tests require REDIS_URL')
  redisA = new IORedis(redisUrl, { maxRetriesPerRequest: 1 })
  redisB = new IORedis(redisUrl, { maxRetriesPerRequest: 1 })
  if (!redisA.options.db || redisA.options.db === 0) {
    throw new Error('Integration tests require a dedicated non-zero Redis database')
  }
  await Promise.all([redisA.ping(), redisB.ping()])
})

beforeEach(async () => {
  await redisA.flushdb()
})

afterAll(async () => {
  await Promise.allSettled([redisA?.quit(), redisB?.quit()])
})

describe('RedisBangumiRateLimiter integration', () => {
  it('shares one token bucket and cooldown across separate clients', async () => {
    const limiterA = new RedisBangumiRateLimiter({
      redisUrl: process.env.REDIS_URL ?? '',
      redis: redisA as unknown as RedisRateLimiterClient,
      minIntervalMs: 150,
      commandTimeoutMs: 1_000,
    })
    const limiterB = new RedisBangumiRateLimiter({
      redisUrl: process.env.REDIS_URL ?? '',
      redis: redisB as unknown as RedisRateLimiterClient,
      minIntervalMs: 150,
      commandTimeoutMs: 1_000,
    })

    const start = Date.now()
    await limiterA.acquire()
    await limiterB.acquire()
    expect(Date.now() - start).toBeGreaterThanOrEqual(110)
    await expect(redisA.exists('ratelimit:bangumi:global')).resolves.toBe(1)

    await limiterA.recordCooldown(200)
    const cooldownTtl = await redisA.pttl('ratelimit:bangumi:cooldown')
    expect(cooldownTtl).toBeGreaterThan(0)
    expect(cooldownTtl).toBeLessThanOrEqual(200)
    const cooldownStart = Date.now()
    await limiterB.acquire()
    expect(Date.now() - cooldownStart).toBeGreaterThanOrEqual(150)
  })
})
