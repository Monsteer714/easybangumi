import { z } from 'zod'
import {
  AcquisitionStatsSchema,
  BindRssItemInputSchema,
  CreateFeedInputSchema,
  RssFeedSchema,
  RssItemBindResultSchema,
  RssItemListQuerySchema,
  RssItemListSchema,
  RssSyncEnqueueResultSchema,
  RssSyncJobSchema,
  SyncFeedsInputSchema,
  UpdateFeedInputSchema,
} from '../schemas/acquisitions-rss'
import { DeleteResultSchema } from '../schemas/common'
import {
  BAD_REQUEST,
  CONFLICT,
  FORBIDDEN,
  NOT_FOUND,
  UNAUTHORIZED,
  idParam,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerAcquisitionsRssRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/feeds',
    tags: ['admin', 'acquisitions'],
    summary: 'List RSS feeds',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('RSS feeds', z.array(RssFeedSchema)),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/feeds/sync',
    tags: ['admin', 'acquisitions'],
    summary: 'Queue an RSS sync job',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(SyncFeedsInputSchema), required: false } },
    responses: {
      202: ctx.jsonResponse('Queued job', RssSyncEnqueueResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/jobs/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Get an RSS sync job',
    security: sessionSecurity,
    request: { params: idParam('id', 'RSS sync job id') },
    responses: {
      200: ctx.jsonResponse('RSS sync job', RssSyncJobSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/feeds',
    tags: ['admin', 'acquisitions'],
    summary: 'Create an RSS feed',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(CreateFeedInputSchema), required: true } },
    responses: {
      201: ctx.jsonResponse('Created RSS feed', RssFeedSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      409: CONFLICT,
    },
  })

  ctx.registry.registerPath({
    method: 'patch',
    path: '/api/admin/feeds/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Update an RSS feed',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Feed id'),
      body: { content: ctx.jsonContent(UpdateFeedInputSchema), required: true },
    },
    responses: {
      200: ctx.jsonResponse('Updated RSS feed', RssFeedSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'delete',
    path: '/api/admin/feeds/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Delete an RSS feed',
    security: sessionSecurity,
    request: { params: idParam('id', 'Feed id') },
    responses: {
      200: ctx.jsonResponse('Delete result', DeleteResultSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/rss/items',
    tags: ['admin', 'acquisitions'],
    summary: 'List RSS items for review',
    security: sessionSecurity,
    request: { query: RssItemListQuerySchema },
    responses: {
      200: ctx.jsonResponse('Paginated RSS items', RssItemListSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/rss/items/{id}/bind',
    tags: ['admin', 'acquisitions'],
    summary: 'Bind an RSS item to an anime and episode',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'RSS item id'),
      body: { content: ctx.jsonContent(BindRssItemInputSchema), required: true },
    },
    responses: {
      200: ctx.jsonResponse('Bound item and task', RssItemBindResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  ctx.registry.registerPath({
    method: 'delete',
    path: '/api/admin/rss/items/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Ignore an RSS item',
    security: sessionSecurity,
    request: { params: idParam('id', 'RSS item id') },
    responses: {
      200: ctx.jsonResponse('Delete result', DeleteResultSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/stats',
    tags: ['admin', 'acquisitions'],
    summary: 'Acquisition statistics',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Acquisition statistics', AcquisitionStatsSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })
}
