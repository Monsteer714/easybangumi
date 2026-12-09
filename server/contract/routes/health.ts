import { HealthResponseSchema } from '../schemas/health'
import type { ContractContext } from '../context'

export function registerHealthRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/health',
    tags: ['health'],
    summary: 'Liveness probe',
    security: [],
    responses: {
      200: ctx.jsonResponse('Process is alive', HealthResponseSchema),
    },
  })
}
