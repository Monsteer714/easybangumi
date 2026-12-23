import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import {
  BANGUMI_RATE_LIMITER,
  RedisBangumiRateLimiter,
  type BangumiRateLimiter,
} from '../bangumi/bangumi-rate-limiter'
import { BangumiClient } from '../bangumi/bangumi.client'
import { env } from '../common/env'
import { PrismaModule } from '../prisma/prisma.module'
import { BangumiService } from './bangumi.service'
import { CatalogAdminController } from './catalog-admin.controller'
import { CatalogController } from './catalog.controller'
import { CatalogImportService } from './catalog-import.service'
import { CatalogService } from './catalog.service'

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [CatalogController, CatalogAdminController],
  providers: [
    CatalogService,
    BangumiService,
    CatalogImportService,
    {
      provide: BANGUMI_RATE_LIMITER,
      useFactory: () =>
        new RedisBangumiRateLimiter({
          redisUrl: env.REDIS_URL,
        }),
    },
    {
      provide: BangumiClient,
      inject: [BANGUMI_RATE_LIMITER],
      useFactory: (rateLimiter: BangumiRateLimiter) => new BangumiClient({ rateLimiter }),
    },
  ],
  exports: [
    CatalogService,
    BangumiService,
    CatalogImportService,
    BangumiClient,
    BANGUMI_RATE_LIMITER,
  ],
})
export class CatalogModule {}
