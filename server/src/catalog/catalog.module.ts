import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { BangumiModule } from '../bangumi/bangumi.module'
import { PrismaModule } from '../prisma/prisma.module'
import { BangumiService } from './bangumi.service'
import { CatalogAdminController } from './catalog-admin.controller'
import { CatalogController } from './catalog.controller'
import { CatalogImportService } from './catalog-import.service'
import { CatalogService } from './catalog.service'

export { createBangumiClient, createBangumiRateLimiter } from '../bangumi/bangumi.module'

@Module({
  imports: [PrismaModule, AuthModule, BangumiModule],
  controllers: [CatalogController, CatalogAdminController],
  providers: [CatalogService, BangumiService, CatalogImportService],
  exports: [BangumiModule, CatalogService, BangumiService, CatalogImportService],
})
export class CatalogModule {}
