import {
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import { AuthService } from './auth.service'

export type AuthenticatedRequest = FastifyRequest & { user?: AuthUser }

export function getSessionToken(
  request: Pick<FastifyRequest, 'cookies' | 'headers'>,
): string | null {
  const parsedCookie = request.cookies?.[env.SESSION_COOKIE]
  if (typeof parsedCookie === 'string' && parsedCookie.length > 0) {
    return parsedCookie
  }

  const header = request.headers.cookie
  if (typeof header !== 'string' || header.length === 0) return null

  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator <= 0) continue

    const name = part.slice(0, separator).trim()
    if (name !== env.SESSION_COOKIE) continue

    const value = part.slice(separator + 1).trim()
    if (value.length === 0) return null
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  return null
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    const token = getSessionToken(request)
    if (!token) {
      throw new UnauthorizedException('Authentication required')
    }

    const user = await this.authService.validateSession(token)
    if (!user) {
      throw new UnauthorizedException('Authentication required')
    }

    request.user = user
    return true
  }
}
