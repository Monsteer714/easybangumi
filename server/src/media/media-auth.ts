import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { AuthService } from '../auth/auth.service'
import { getSessionToken } from '../auth/session.guard'

const MEDIA_PREFIX = '/media'

export type SessionValidator = Pick<AuthService, 'validateSession'>

function requestPath(url: string): string {
  const queryIndex = url.indexOf('?')
  return queryIndex === -1 ? url : url.slice(0, queryIndex)
}

export function isMediaRequest(url: string): boolean {
  const pathname = requestPath(url)
  return pathname === MEDIA_PREFIX || pathname.startsWith(`${MEDIA_PREFIX}/`)
}

export function registerMediaAuth(app: FastifyInstance, authService: SessionValidator): void {
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    if (!isMediaRequest(request.url)) return

    const token = getSessionToken(request)
    const user = token ? await authService.validateSession(token) : null
    if (user) return

    reply
      .code(401)
      .header('Cache-Control', 'no-store')
      .type('application/json')
      .send({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Authentication required',
      })
    return reply
  })
}
