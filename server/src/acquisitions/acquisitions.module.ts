import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { JobsModule } from '../jobs/jobs.module'
import { AcquisitionsController } from './acquisitions.controller'
import { AcquisitionsService } from './acquisitions.service'
import { IdentifyService } from './identify.service'
import { QbittorrentService } from './qbittorrent.client'
import { RssService } from './rss.service'
import { RssScheduler } from './rss.scheduler'

@Module({
  imports: [AuthModule, JobsModule],
  controllers: [AcquisitionsController],
  providers: [AcquisitionsService, QbittorrentService, IdentifyService, RssService, RssScheduler],
  exports: [AcquisitionsService, QbittorrentService, IdentifyService, RssService],
})
export class AcquisitionsModule {}
