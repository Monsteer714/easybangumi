import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
  type PipeTransform,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import '@fastify/cookie'
import type { AuthUser } from '../common/auth-user'
import { CurrentUser } from '../common/current-user.decorator'
import { env } from '../common/env'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import { AdminGuard } from './admin.guard'
import { AuthService, type SessionMeta, type SessionSummary } from './auth.service'
import {
  changePasswordSchema,
  createInviteSchema,
  localLoginSchema,
  loginSchema,
  registerSchema,
  sessionIdSchema,
  type ChangePasswordInput,
  type CreateInviteInput,
  type LoginInput,
  type RegisterInput,
} from './dto'
import {
  DisabledInLocalMode,
  getAuthConfig,
  isLocalMode,
  LOCAL_MODE_DISABLED_MESSAGES,
  LocalModeGuard,
  type AuthConfig,
} from './local-mode'
import { getSessionToken, SessionGuard } from './session.guard'

function requestMeta(request: FastifyRequest): SessionMeta {
  return {
    ip: request.ip,
    userAgent: request.headers['user-agent'],
  }
}

class LoginSchemaPipe implements PipeTransform<unknown, LoginInput> {
  transform(value: unknown): LoginInput {
    return new ZodValidationPipe(isLocalMode() ? localLoginSchema : loginSchema).transform(value)
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get('config')
  config(): AuthConfig {
    return getAuthConfig()
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new LoginSchemaPipe()) body: LoginInput,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthUser> {
    const result = await this.authService.login(body.username, body.password, requestMeta(request))
    this.setSessionCookie(reply, result.token, result.expiresAt)
    return result.user
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ ok: true }> {
    const token = getSessionToken(request)
    if (token) {
      await this.authService.logout(token)
    }
    this.clearSessionCookie(reply)
    return { ok: true }
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@CurrentUser() user: AuthUser): AuthUser {
    return user
  }

  // Caddy forward_auth and media clients only need the status code: 204 for a
  // live session, 401 from SessionGuard otherwise. Keep the success body empty.
  @Get('verify')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  verify(): void {}

  @Post('register')
  @UseGuards(LocalModeGuard)
  @DisabledInLocalMode(LOCAL_MODE_DISABLED_MESSAGES.registration)
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterInput,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthUser> {
    const result = await this.authService.registerWithInvite(
      body.code,
      body.username,
      body.password,
      body.name,
      requestMeta(request),
    )
    this.setSessionCookie(reply, result.token, result.expiresAt)
    return result.user
  }

  @Post('invites')
  @UseGuards(LocalModeGuard, SessionGuard, AdminGuard)
  @DisabledInLocalMode(LOCAL_MODE_DISABLED_MESSAGES.inviteCreation)
  createInvite(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createInviteSchema)) body: CreateInviteInput,
  ): Promise<{ code: string; expiresAt: Date }> {
    return this.authService.createInvite(user.id, body.expiresInHours)
  }

  @Get('sessions')
  @UseGuards(SessionGuard)
  listSessions(@CurrentUser() user: AuthUser): Promise<SessionSummary[]> {
    return this.authService.listSessions(user.id)
  }

  @Delete('sessions/:id')
  @UseGuards(SessionGuard)
  revokeSession(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(sessionIdSchema)) sessionId: string,
  ): Promise<{ revoked: boolean }> {
    return this.authService.revokeSession(user.id, sessionId)
  }

  @Post('change-password')
  @UseGuards(LocalModeGuard, SessionGuard)
  @DisabledInLocalMode(LOCAL_MODE_DISABLED_MESSAGES.passwordChange)
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(changePasswordSchema)) body: ChangePasswordInput,
    @Req() request: FastifyRequest,
  ): Promise<{ ok: true }> {
    await this.authService.changePassword(
      user.id,
      body.currentPassword,
      body.newPassword,
      getSessionToken(request) ?? undefined,
    )
    return { ok: true }
  }

  private setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
    const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
    reply.setCookie(env.SESSION_COOKIE, token, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
      maxAge,
    })
  }

  private clearSessionCookie(reply: FastifyReply): void {
    reply.clearCookie(env.SESSION_COOKIE, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
    })
  }
}
