import { z } from 'zod'
import { OkResponseSchema } from '../schemas/common'
import {
  BangumiRetryResultSchema,
  BangumiStartInputSchema,
  BangumiStartResultSchema,
  BangumiStatusSchema,
} from '../schemas/bangumi-auth'
import {
  BAD_REQUEST,
  CONFLICT,
  NOT_FOUND,
  UNAUTHORIZED,
  errorResponse,
  sessionSecurity,
  type ContractContext,
} from '../context'

const SERVICE_UNAVAILABLE = errorResponse('Bangumi OAuth is not configured')

export function registerBangumiAuthRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/bangumi/start',
    tags: ['auth'],
    summary: 'Start Bangumi account linking or reauthorization',
    security: sessionSecurity,
    request: {
      body: { content: ctx.jsonContent(BangumiStartInputSchema), required: false },
    },
    responses: {
      200: ctx.jsonResponse('Bangumi OAuth authorize URL', BangumiStartResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      409: CONFLICT,
      503: SERVICE_UNAVAILABLE,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/auth/bangumi/callback',
    tags: ['auth'],
    summary: 'Bangumi OAuth callback redirect',
    security: [],
    request: {
      query: z.object({
        state: z.string().optional(),
        code: z.string().optional(),
        error: z.string().optional(),
      }),
    },
    responses: {
      302: { description: 'Redirect to the validated return path with result query parameters' },
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/auth/bangumi/status',
    tags: ['auth'],
    summary: 'Current user Bangumi linking status',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Bangumi linking status', BangumiStatusSchema),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/bangumi/unbind',
    tags: ['auth'],
    summary: 'Unbind the current user Bangumi account',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Bangumi account unbound', OkResponseSchema),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/bangumi/retry',
    tags: ['auth'],
    summary: 'Retry failed Bangumi outbox events for the current active account',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Requeued event count', BangumiRetryResultSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
      409: CONFLICT,
      503: SERVICE_UNAVAILABLE,
    },
  })
}
