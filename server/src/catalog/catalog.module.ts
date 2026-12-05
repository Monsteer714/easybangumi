import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { PrismaModule } from '../prisma/prisma.module'
import { BangumiClient } from './bangumi.client'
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
    BangumiClient,
    BangumiService,
    CatalogImportService,
  ],
  exports: [CatalogService, BangumiService, CatalogImportService],
})
export class CatalogModule {}
