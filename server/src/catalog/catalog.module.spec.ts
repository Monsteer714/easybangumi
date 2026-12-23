import { describe, expect, it } from 'vitest'
import { BangumiClient } from '../bangumi/bangumi.client'
import { RedisBangumiRateLimiter } from '../bangumi/bangumi-rate-limiter'
import { createBangumiClient, createBangumiRateLimiter } from './catalog.module'

describe('CatalogModule factories', () => {
  it('creates one shared limiter and a client using it', () => {
    const limiter = createBangumiRateLimiter()
    expect(limiter).toBeInstanceOf(RedisBangumiRateLimiter)

    const client = createBangumiClient(limiter)
    expect(client).toBeInstanceOf(BangumiClient)
  })
})
