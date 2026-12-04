import { Module } from '@nestjs/common'
import { JOBS_PORT } from './contracts'
import { JobsService } from './jobs.service'

@Module({
  providers: [JobsService, { provide: JOBS_PORT, useExisting: JobsService }],
  exports: [JobsService, JOBS_PORT],
})
export class JobsModule {}
