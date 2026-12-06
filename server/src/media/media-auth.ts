import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { AuthService } from '../auth/auth.service'
import { getSessionToken } from '../auth/session.guard'

const MEDIA_PREFIX = '/media'
const PUBLIC_COVER_PATTERN = /^\/media\/covers\/[A-Za-z0-9._-]+$/

export type SessionValidator = Pick<AuthService, 'validateSession'>

function requestPath(url: string): string {
  const queryIndex = url.indexOf('?')
  return queryIndex === -1 ? url : url.slice(0, queryIndex)
}

export function isMediaRequest(url: string): boolean {
  const pathname = requestPath(url)
  return pathname === MEDIA_PREFIX || pathname.startsWith(`${MEDIA_PREFIX}/`)
}

/**
 * Bangumi cover art is public catalog metadata. Keeping it session-free lets
 * anonymous visitors browse the catalog without exposing episode media.
 */
export function isPublicCoverRequest(url: string): boolean {
  return PUBLIC_COVER_PATTERN.test(requestPath(url))
}

export function registerMediaAuth(app: FastifyInstance, authService: SessionValidator): void {
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    if (!isMediaRequest(request.url)) return
    if (isPublicCoverRequest(request.url)) return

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
