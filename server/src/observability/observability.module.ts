import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { JobsModule } from '../jobs/jobs.module'
import { ObservabilityController } from './observability.controller'
import { ObservabilityService } from './observability.service'

@Module({
  imports: [AuthModule, JobsModule],
  controllers: [ObservabilityController],
  providers: [ObservabilityService],
})
export class ObservabilityModule {}
