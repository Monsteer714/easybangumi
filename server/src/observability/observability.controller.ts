import { Controller, Get, UseGuards } from '@nestjs/common'
import { AdminGuard } from '../auth/admin.guard'
import { SessionGuard } from '../auth/session.guard'
import { ObservabilityService, type SystemStatus } from './observability.service'

@Controller('admin/system')
@UseGuards(SessionGuard, AdminGuard)
export class ObservabilityController {
  constructor(private readonly observability: ObservabilityService) {}

  @Get('status')
  status(): Promise<SystemStatus> {
    return this.observability.getStatus()
  }
}
