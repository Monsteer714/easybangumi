import { Module } from '@nestjs/common'
import { BangumiAuthController } from '../bangumi/bangumi-auth.controller'
import { BangumiModule } from '../bangumi/bangumi.module'
import { BangumiOAuthService } from '../bangumi/bangumi-oauth.service'
import { JobsModule } from '../jobs/jobs.module'
import { PrismaModule } from '../prisma/prisma.module'
import { AdminGuard } from './admin.guard'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { LocalModeGuard } from './local-mode'
import { SessionGuard } from './session.guard'

@Module({
  imports: [PrismaModule, BangumiModule, JobsModule],
  controllers: [AuthController, BangumiAuthController],
  providers: [AuthService, SessionGuard, AdminGuard, LocalModeGuard, BangumiOAuthService],
  exports: [AuthService, SessionGuard, AdminGuard],
})
export class AuthModule {}
