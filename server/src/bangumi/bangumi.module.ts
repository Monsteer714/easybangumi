import { Module } from '@nestjs/common'
import { env } from '../common/env'
import {
  BANGUMI_RATE_LIMITER,
  RedisBangumiRateLimiter,
  type BangumiRateLimiter,
} from './bangumi-rate-limiter'
import { BangumiClient } from './bangumi.client'
import { parseBangumiOAuthConfig, type BangumiOAuthConfig } from './bangumi.config'

export const BANGUMI_OAUTH_CONFIG = Symbol('BANGUMI_OAUTH_CONFIG')

export function createBangumiRateLimiter(): BangumiRateLimiter {
  return new RedisBangumiRateLimiter({
    redisUrl: env.REDIS_URL,
  })
}

export function createBangumiOAuthConfig(): BangumiOAuthConfig {
  return parseBangumiOAuthConfig(env)
}

export function createBangumiClient(
  rateLimiter: BangumiRateLimiter,
  bangumiConfig: BangumiOAuthConfig = createBangumiOAuthConfig(),
): BangumiClient {
  return new BangumiClient({
    rateLimiter,
    ...(bangumiConfig.enabled ? { baseUrl: bangumiConfig.apiBaseUrl } : {}),
  })
}

@Module({
  providers: [
    {
      provide: BANGUMI_OAUTH_CONFIG,
      useFactory: createBangumiOAuthConfig,
    },
    {
      provide: BANGUMI_RATE_LIMITER,
      useFactory: createBangumiRateLimiter,
    },
    {
      provide: BangumiClient,
      inject: [BANGUMI_RATE_LIMITER, BANGUMI_OAUTH_CONFIG],
      useFactory: createBangumiClient,
    },
  ],
  exports: [BANGUMI_OAUTH_CONFIG, BANGUMI_RATE_LIMITER, BangumiClient],
})
export class BangumiModule {}
