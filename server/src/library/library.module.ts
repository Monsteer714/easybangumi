import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { LibraryController, ProgressController } from './library.controller'
import { LibraryService } from './library.service'

@Module({
  imports: [AuthModule],
  controllers: [LibraryController, ProgressController],
  providers: [LibraryService],
  exports: [LibraryService],
})
export class LibraryModule {}
