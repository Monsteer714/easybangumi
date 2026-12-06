import { Module } from '@nestjs/common'
import { AcquisitionsModule } from '../acquisitions/acquisitions.module'
import { CatalogModule } from '../catalog/catalog.module'
import { JobsModule } from '../jobs/jobs.module'
import { MediaModule } from '../media/media.module'
import { PrismaModule } from '../prisma/prisma.module'
import { PipelineService } from './pipeline.service'
import { WorkerHeartbeatService } from './worker-heartbeat.service'
import { WorkerService } from './worker.service'

@Module({
  imports: [PrismaModule, JobsModule, AcquisitionsModule, CatalogModule, MediaModule],
  providers: [PipelineService, WorkerService, WorkerHeartbeatService],
})
export class WorkerModule {}
