import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { ScheduleModule } from '@nestjs/schedule'
import { AcquisitionsModule } from './acquisitions/acquisitions.module'
import { RssScheduler } from './acquisitions/rss.scheduler'
import { AuthModule } from './auth/auth.module'
import { CatalogModule } from './catalog/catalog.module'
import { CatalogScheduler } from './catalog/catalog.scheduler'
import { HealthController } from './health/health.controller'
import { JobsModule } from './jobs/jobs.module'
import { LibraryModule } from './library/library.module'
import { MediaModule } from './media/media.module'
import { ObservabilityModule } from './observability/observability.module'
import { PlaybackModule } from './playback/playback.module'
import { PrismaModule } from './prisma/prisma.module'
import { RoomsModule } from './rooms/rooms.module'

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    JobsModule,
    AuthModule,
    CatalogModule,
    LibraryModule,
    PlaybackModule,
    RoomsModule,
    MediaModule,
    AcquisitionsModule,
    ObservabilityModule,
  ],
  controllers: [HealthController],
  providers: [CatalogScheduler, RssScheduler],
})
export class AppModule {}
