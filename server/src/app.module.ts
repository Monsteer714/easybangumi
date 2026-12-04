import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { ScheduleModule } from '@nestjs/schedule'
import { AuthModule } from './auth/auth.module'
import { CatalogModule } from './catalog/catalog.module'
import { LibraryModule } from './library/library.module'
import { PlaybackModule } from './playback/playback.module'
import { RoomsModule } from './rooms/rooms.module'
import { AcquisitionsModule } from './acquisitions/acquisitions.module'
import { HealthController } from './health/health.controller'
import { JobsModule } from './jobs/jobs.module'
import { PrismaModule } from './prisma/prisma.module'

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ScheduleModule.forRoot(), PrismaModule, JobsModule, AuthModule, CatalogModule, LibraryModule, PlaybackModule, RoomsModule, AcquisitionsModule],
  controllers: [HealthController],
})
export class AppModule {}
