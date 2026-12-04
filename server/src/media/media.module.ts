import { Module } from '@nestjs/common'
import { PrismaModule } from '../prisma/prisma.module'
import { MediaService } from './media.service'
import { FfmpegRunner, MEDIA_PROCESS_RUNNER, TranscodeService } from './transcode.service'

@Module({
  imports: [PrismaModule],
  providers: [
    MediaService,
    TranscodeService,
    FfmpegRunner,
    { provide: MEDIA_PROCESS_RUNNER, useExisting: FfmpegRunner },
  ],
  exports: [MediaService, TranscodeService],
})
export class MediaModule {}
