import { z } from 'zod'
import {
  ContinueWatchingItemSchema,
  DeleteLibraryEntryResultSchema,
  LibraryEntrySchema,
  LibraryStatsSchema,
  ProgressHistoryPageSchema,
  SavedLibraryEntrySchema,
  SavedProgressSchema,
  UpdateProgressInputSchema,
  UpsertLibraryEntryInputSchema,
} from '../schemas/library'
import {
  BAD_REQUEST,
  NOT_FOUND,
  UNAUTHORIZED,
  idParam,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerLibraryRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/library',
    tags: ['library'],
    summary: 'List the current user library',
    security: sessionSecurity,
    request: {
      query: z.object({
        status: z.enum(['WATCHING', 'WISH', 'DONE']).optional(),
      }),
    },
    responses: {
      200: ctx.jsonResponse('Library entries', z.array(LibraryEntrySchema)),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/library/continue',
    tags: ['library'],
    summary: 'Continue watching list',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Continue watching items', z.array(ContinueWatchingItemSchema)),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/library/stats',
    tags: ['library'],
    summary: 'Library statistics',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Library statistics', LibraryStatsSchema),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'put',
    path: '/api/library/{animeId}',
    tags: ['library'],
    summary: 'Follow an anime or change its status',
    security: sessionSecurity,
    request: {
      params: idParam('animeId', 'Anime id'),
      body: { content: ctx.jsonContent(UpsertLibraryEntryInputSchema), required: true },
    },
    responses: {
      200: ctx.jsonResponse('Saved library entry', SavedLibraryEntrySchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'delete',
    path: '/api/library/{animeId}',
    tags: ['library'],
    summary: 'Remove an anime from the library',
    security: sessionSecurity,
    request: { params: idParam('animeId', 'Anime id') },
    responses: {
      200: ctx.jsonResponse('Delete result', DeleteLibraryEntryResultSchema),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/progress/history',
    tags: ['library'],
    summary: 'Read-only watch history for the current user (latest episode per anime)',
    security: sessionSecurity,
    request: {
      query: z.object({
        q: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      }),
    },
    responses: {
      200: ctx.jsonResponse('Progress history page', ProgressHistoryPageSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'put',
    path: '/api/progress/{episodeId}',
    tags: ['library'],
    summary: 'Write watch progress',
    security: sessionSecurity,
    request: {
      params: idParam('episodeId', 'Episode id'),
      body: { content: ctx.jsonContent(UpdateProgressInputSchema), required: true },
    },
    responses: {
      200: ctx.jsonResponse('Saved progress', SavedProgressSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })
}
