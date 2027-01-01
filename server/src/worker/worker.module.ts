import { Module } from '@nestjs/common'
import { AcquisitionsModule } from '../acquisitions/acquisitions.module'
import { BangumiModule } from '../bangumi/bangumi.module'
import { BangumiSyncService } from '../bangumi/bangumi-sync.service'
import { CatalogModule } from '../catalog/catalog.module'
import { JobsModule } from '../jobs/jobs.module'
import { MediaModule } from '../media/media.module'
import { PrismaModule } from '../prisma/prisma.module'
import { PipelineService } from './pipeline.service'
import { WorkerHeartbeatService } from './worker-heartbeat.service'
import { WorkerService } from './worker.service'

@Module({
  imports: [
    PrismaModule,
    JobsModule,
    BangumiModule,
    AcquisitionsModule,
    CatalogModule,
    MediaModule,
  ],
  providers: [PipelineService, BangumiSyncService, WorkerService, WorkerHeartbeatService],
})
export class WorkerModule {}
