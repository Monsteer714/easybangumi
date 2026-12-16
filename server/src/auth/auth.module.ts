import { Module } from '@nestjs/common'
import { PrismaModule } from '../prisma/prisma.module'
import { AdminGuard } from './admin.guard'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { LocalModeGuard } from './local-mode'
import { SessionGuard } from './session.guard'

@Module({
  imports: [PrismaModule],
  controllers: [AuthController],
  providers: [AuthService, SessionGuard, AdminGuard, LocalModeGuard],
  exports: [AuthService, SessionGuard, AdminGuard],
})
export class AuthModule {}
