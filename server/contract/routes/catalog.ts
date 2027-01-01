import { z } from 'zod'
import {
  AnimeUpdatesPageSchema,
  CalendarDaySchema,
  CatalogAnimeDetailSchema,
  CatalogAnimeListSchema,
  CatalogEpisodeSchema,
} from '../schemas/catalog'
import { BAD_REQUEST, NOT_FOUND, slugParam, type ContractContext } from '../context'

export function registerCatalogRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/anime',
    tags: ['catalog'],
    summary: 'List catalog anime',
    security: [],
    request: {
      query: z.object({
        q: z.string().optional(),
        genre: z.string().optional(),
        status: z.string().optional(),
        sort: z.enum(['rating', 'popularity', 'date', 'title']).optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(48).optional(),
      }),
    },
    responses: {
      200: ctx.jsonResponse('Paginated anime list', CatalogAnimeListSchema),
      400: BAD_REQUEST,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/anime/calendar',
    tags: ['catalog'],
    summary: 'Airing calendar grouped by weekday',
    security: [],
    responses: {
      200: ctx.jsonResponse('Calendar days', z.array(CalendarDaySchema)),
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/anime/genres',
    tags: ['catalog'],
    summary: 'List catalog genres',
    security: [],
    responses: {
      200: ctx.jsonResponse('Genres', z.array(z.string())),
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/anime/updates',
    tags: ['catalog'],
    summary: 'Playable airing anime updates grouped per anime and UTC+8 day',
    security: [],
    request: {
      query: z.object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      }),
    },
    responses: {
      200: ctx.jsonResponse('Anime updates page', AnimeUpdatesPageSchema),
      400: BAD_REQUEST,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/anime/{slug}/episodes',
    tags: ['catalog'],
    summary: 'List episodes for an anime',
    security: [],
    request: { params: slugParam },
    responses: {
      200: ctx.jsonResponse('Episodes', z.array(CatalogEpisodeSchema)),
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/anime/{slug}',
    tags: ['catalog'],
    summary: 'Anime detail',
    security: [],
    request: { params: slugParam },
    responses: {
      200: ctx.jsonResponse('Anime detail', CatalogAnimeDetailSchema),
      404: NOT_FOUND,
    },
  })
}
