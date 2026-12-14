import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common'
import { Role } from '@prisma/client'
import type { AuthenticatedRequest } from './session.guard'

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    if (!request.user || request.user.role !== Role.ADMIN) {
      throw new ForbiddenException('Administrator access required')
    }
    return true
  }
}
