import { z } from 'zod'
import { PlaybackResponseSchema } from '../schemas/playback'
import {
  NOT_FOUND,
  UNAUTHORIZED,
  idParam,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerPlaybackRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/playback/episodes/{episodeId}',
    tags: ['playback'],
    summary: 'Playback source for an episode id',
    security: sessionSecurity,
    request: { params: idParam('episodeId', 'Episode id') },
    responses: {
      200: ctx.jsonResponse('Playback state', PlaybackResponseSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/playback/anime/{slug}/episodes/{number}',
    tags: ['playback'],
    summary: 'Playback source by anime slug and episode number',
    security: sessionSecurity,
    request: {
      params: z.object({
        slug: z.string(),
        number: z.coerce.number().positive(),
      }),
    },
    responses: {
      200: ctx.jsonResponse('Playback state', PlaybackResponseSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })
}
