import { SystemStatusSchema } from '../schemas/observability'
import {
  FORBIDDEN,
  UNAUTHORIZED,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerObservabilityRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/system/status',
    tags: ['admin', 'observability'],
    summary: 'API, database, Redis, worker, and queue status',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('System status', SystemStatusSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })
}
