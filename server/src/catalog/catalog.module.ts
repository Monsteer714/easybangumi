import { Module } from '@nestjs/common'
import { PrismaModule } from '../prisma/prisma.module'
import { BangumiClient } from './bangumi.client'
import { BangumiService } from './bangumi.service'
import { CatalogController } from './catalog.controller'
import { CatalogService } from './catalog.service'
import { CatalogScheduler } from './catalog.scheduler'

@Module({
  imports: [PrismaModule],
  controllers: [CatalogController],
  providers: [CatalogService, BangumiClient, BangumiService, CatalogScheduler],
  exports: [CatalogService, BangumiService],
})
export class CatalogModule {}
