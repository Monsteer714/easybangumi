import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { CatalogModule } from '../catalog/catalog.module'
import { JobsModule } from '../jobs/jobs.module'
import { AcquisitionsController } from './acquisitions.controller'
import { AcquisitionsService } from './acquisitions.service'
import { IdentifyService } from './identify.service'
import { QbSnapshotService } from './qb-snapshot.service'
import { QbittorrentService } from './qbittorrent.client'
import { RssService } from './rss.service'

@Module({
  imports: [AuthModule, JobsModule, CatalogModule],
  controllers: [AcquisitionsController],
  providers: [
    AcquisitionsService,
    QbittorrentService,
    QbSnapshotService,
    IdentifyService,
    RssService,
  ],
  exports: [
    AcquisitionsService,
    QbittorrentService,
    QbSnapshotService,
    IdentifyService,
    RssService,
  ],
})
export class AcquisitionsModule {}
