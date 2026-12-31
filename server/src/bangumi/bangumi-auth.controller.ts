import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import '@fastify/cookie'
import { AuthService } from '../auth/auth.service'
import { getSessionToken, SessionGuard } from '../auth/session.guard'
import type { AuthUser } from '../common/auth-user'
import { CurrentUser } from '../common/current-user.decorator'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import { startBangumiSchema, type BangumiStartInput } from './bangumi-auth.dto'
import {
  BangumiOAuthService,
  type BangumiRetryResult,
  type BangumiStartResult,
  type BangumiStatus,
} from './bangumi-oauth.service'

function singleQueryValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

@Controller('auth/bangumi')
export class BangumiAuthController {
  constructor(
    private readonly bangumiAuth: BangumiOAuthService,
    private readonly authService: AuthService,
  ) {}

  @Post('start')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  start(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(startBangumiSchema)) body: BangumiStartInput,
  ): Promise<BangumiStartResult> {
    return this.bangumiAuth.start(user.id, body)
  }

  @Get('callback')
  async callback(
    @Query() query: Record<string, unknown>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const token = getSessionToken(request)
    const user = token ? await this.authService.validateSession(token) : null
    const location = await this.bangumiAuth.callback({
      state: singleQueryValue(query.state),
      code: singleQueryValue(query.code),
      error: singleQueryValue(query.error),
      userId: user?.id ?? null,
    })
    void reply.header('Cache-Control', 'no-store')
    reply.redirect(location, HttpStatus.FOUND)
  }

  @Get('status')
  @UseGuards(SessionGuard)
  status(@CurrentUser() user: AuthUser): Promise<BangumiStatus> {
    return this.bangumiAuth.status(user.id)
  }

  @Post('unbind')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  unbind(@CurrentUser() user: AuthUser): Promise<{ ok: true }> {
    return this.bangumiAuth.unbind(user.id)
  }

  @Post('retry')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  retry(@CurrentUser() user: AuthUser): Promise<BangumiRetryResult> {
    return this.bangumiAuth.retry(user.id)
  }
}
