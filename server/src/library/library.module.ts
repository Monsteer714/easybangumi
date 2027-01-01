import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { JobsModule } from '../jobs/jobs.module'
import { LibraryController, ProgressController } from './library.controller'
import { LibraryService } from './library.service'

@Module({
  imports: [AuthModule, JobsModule],
  controllers: [LibraryController, ProgressController],
  providers: [LibraryService],
  exports: [LibraryService],
})
export class LibraryModule {}
