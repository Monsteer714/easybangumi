import { extendZodWithOpenApi, OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import {
  AcquisitionStatsSchema,
  AddMessageInputSchema,
  AuthUserSchema,
  BangumiImportInputSchema,
  BangumiSearchQuerySchema,
  BangumiSearchResultSchema,
  BindRssItemInputSchema,
  CalendarDaySchema,
  CatalogAnimeDetailSchema,
  CatalogAnimeListSchema,
  CatalogEpisodeSchema,
  CatalogImportResultSchema,
  ChangePasswordInputSchema,
  ConfirmMatchInputSchema,
  ContinueWatchingItemSchema,
  CreateFeedInputSchema,
  CreateInviteInputSchema,
  CreateMagnetInputSchema,
  CreateRoomInputSchema,
  CreatedInviteSchema,
  DeleteLibraryEntryResultSchema,
  DeleteResultSchema,
  DownloadTaskSchema,
  ErrorResponseSchema,
  HealthResponseSchema,
  LibraryEntrySchema,
  LibraryStatsSchema,
  ListMessagesQuerySchema,
  LoginInputSchema,
  OkResponseSchema,
  PlaybackResponseSchema,
  RegisterInputSchema,
  RevokeSessionResultSchema,
  RoomLeaveResultSchema,
  RoomMessageSchema,
  RoomSnapshotSchema,
  RoomSummarySchema,
  RssFeedSchema,
  RssItemBindResultSchema,
  RssItemListQuerySchema,
  RssItemListSchema,
  RssSyncEnqueueResultSchema,
  RssSyncJobSchema,
  SavedLibraryEntrySchema,
  SavedProgressSchema,
  SessionSummarySchema,
  SyncFeedsInputSchema,
  SystemStatusSchema,
  TaskItemSchema,
  TaskListQuerySchema,
  TaskListSchema,
  TaskPauseResultSchema,
  UpdateFeedInputSchema,
  UpdateProgressInputSchema,
  UpsertLibraryEntryInputSchema,
  schemaRegistry,
} from './schemas'

extendZodWithOpenApi(z)

const SESSION_COOKIE_NAME = 'eb_session'

type SchemaRef = { $ref: string }
type ArrayRef = { type: 'array'; items: SchemaRef | { type: 'string' } }
type SchemaInput = z.ZodTypeAny | SchemaRef | ArrayRef

const schemaNames = new WeakMap<object, string>()
for (const [name, schema] of Object.entries(schemaRegistry)) {
  schemaNames.set(schema, name)
}

function schemaRef(name: string): SchemaRef {
  return { $ref: `#/components/schemas/${name}` }
}

/**
 * Prefer component references. The generator inlines a schema once it has
 * already emitted the component; explicit `$ref`s keep the document small and
 * make generated client types resolve to the named components.
 */
function toSchemaInput(schema: z.ZodTypeAny): SchemaInput {
  const name = schemaNames.get(schema)
  if (name) return schemaRef(name)

  if (schema instanceof z.ZodArray) {
    const element = schema.element as z.ZodTypeAny
    const elementName = schemaNames.get(element)
    if (elementName) return { type: 'array', items: schemaRef(elementName) }
    if (element instanceof z.ZodString) return { type: 'array', items: { type: 'string' } }
  }

  return schema
}

const jsonContent = (schema: z.ZodTypeAny) => ({
  'application/json': { schema: toSchemaInput(schema) },
})

const jsonResponse = (description: string, schema: z.ZodTypeAny) => ({
  description,
  content: jsonContent(schema),
})

const errorResponse = (description: string) => jsonResponse(description, ErrorResponseSchema)

const UNAUTHORIZED = errorResponse('Authentication required')
const FORBIDDEN = errorResponse('Administrator role required')
const NOT_FOUND = errorResponse('Resource not found')
const BAD_REQUEST = errorResponse('Invalid request')
const CONFLICT = errorResponse('Request conflicts with the current state')
const RATE_LIMITED = errorResponse('Too many requests')
const BAD_GATEWAY = errorResponse('Upstream service failed')
const GATEWAY_TIMEOUT = errorResponse('Upstream service timed out')

const sessionSecurity = [{ sessionCookie: [] }]

const slugParam = z.object({
  slug: z.string().describe('Anime slug, for example bgm-665390'),
})

const idParam = (name: string, description: string) =>
  z.object({ [name]: z.string().describe(description) })

function buildRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry()

  for (const [name, schema] of Object.entries(schemaRegistry)) {
    registry.register(name, schema)
  }

  registry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey',
    in: 'cookie',
    name: SESSION_COOKIE_NAME,
    description:
      'HttpOnly session cookie issued by POST /api/auth/login. Change the name with SESSION_COOKIE.',
  })

  // -------------------------------------------------------------------------
  // Health
  // -------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/health',
    tags: ['health'],
    summary: 'Liveness probe',
    security: [],
    responses: {
      200: jsonResponse('Process is alive', HealthResponseSchema),
    },
  })

  // -------------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------------

  registry.registerPath({
    method: 'post',
    path: '/api/auth/login',
    tags: ['auth'],
    summary: 'Sign in and set the session cookie',
    security: [],
    request: { body: { content: jsonContent(LoginInputSchema), required: true } },
    responses: {
      200: jsonResponse('Authenticated user', AuthUserSchema),
      400: BAD_REQUEST,
      401: errorResponse('Invalid credentials'),
      429: RATE_LIMITED,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/auth/logout',
    tags: ['auth'],
    summary: 'Clear the current session',
    security: [],
    responses: {
      200: jsonResponse('Session cleared', OkResponseSchema),
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/auth/me',
    tags: ['auth'],
    summary: 'Current session user',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('Authenticated user', AuthUserSchema),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/auth/verify',
    tags: ['auth'],
    summary: 'Session check for forward-auth proxies',
    security: sessionSecurity,
    responses: {
      204: { description: 'Session is valid' },
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/auth/register',
    tags: ['auth'],
    summary: 'Redeem an invite code and sign in',
    security: [],
    request: { body: { content: jsonContent(RegisterInputSchema), required: true } },
    responses: {
      201: jsonResponse('Registered user', AuthUserSchema),
      400: BAD_REQUEST,
      409: CONFLICT,
      429: RATE_LIMITED,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/auth/invites',
    tags: ['auth'],
    summary: 'Create an invite code',
    security: sessionSecurity,
    request: { body: { content: jsonContent(CreateInviteInputSchema), required: false } },
    responses: {
      201: jsonResponse('Created invite', CreatedInviteSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/auth/sessions',
    tags: ['auth'],
    summary: 'List active sessions',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('Active sessions', z.array(SessionSummarySchema)),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'delete',
    path: '/api/auth/sessions/{id}',
    tags: ['auth'],
    summary: 'Revoke a session',
    security: sessionSecurity,
    request: { params: idParam('id', 'Session id') },
    responses: {
      200: jsonResponse('Revocation result', RevokeSessionResultSchema),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/auth/change-password',
    tags: ['auth'],
    summary: 'Change the current user password',
    security: sessionSecurity,
    request: { body: { content: jsonContent(ChangePasswordInputSchema), required: true } },
    responses: {
      200: jsonResponse('Password changed', OkResponseSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
    },
  })

  // -------------------------------------------------------------------------
  // Catalog
  // -------------------------------------------------------------------------

  registry.registerPath({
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
      200: jsonResponse('Paginated anime list', CatalogAnimeListSchema),
      400: BAD_REQUEST,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/anime/calendar',
    tags: ['catalog'],
    summary: 'Airing calendar grouped by weekday',
    security: [],
    responses: {
      200: jsonResponse('Calendar days', z.array(CalendarDaySchema)),
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/anime/genres',
    tags: ['catalog'],
    summary: 'List catalog genres',
    security: [],
    responses: {
      200: jsonResponse('Genres', z.array(z.string())),
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/anime/{slug}/episodes',
    tags: ['catalog'],
    summary: 'List episodes for an anime',
    security: [],
    request: { params: slugParam },
    responses: {
      200: jsonResponse('Episodes', z.array(CatalogEpisodeSchema)),
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/anime/{slug}',
    tags: ['catalog'],
    summary: 'Anime detail',
    security: [],
    request: { params: slugParam },
    responses: {
      200: jsonResponse('Anime detail', CatalogAnimeDetailSchema),
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/catalog/bangumi/search',
    tags: ['admin', 'catalog'],
    summary: 'Search Bangumi subjects',
    security: sessionSecurity,
    request: {
      query: BangumiSearchQuerySchema,
    },
    responses: {
      200: jsonResponse('Search results', BangumiSearchResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      429: RATE_LIMITED,
      502: BAD_GATEWAY,
      504: GATEWAY_TIMEOUT,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/admin/catalog/bangumi/import',
    tags: ['admin', 'catalog'],
    summary: 'Import a Bangumi subject into the catalog',
    security: sessionSecurity,
    request: { body: { content: jsonContent(BangumiImportInputSchema), required: true } },
    responses: {
      200: jsonResponse('Imported anime', CatalogImportResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      429: RATE_LIMITED,
      502: BAD_GATEWAY,
      504: GATEWAY_TIMEOUT,
    },
  })

  // -------------------------------------------------------------------------
  // Library and progress
  // -------------------------------------------------------------------------

  registry.registerPath({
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
      200: jsonResponse('Library entries', z.array(LibraryEntrySchema)),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/library/continue',
    tags: ['library'],
    summary: 'Continue watching list',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('Continue watching items', z.array(ContinueWatchingItemSchema)),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/library/stats',
    tags: ['library'],
    summary: 'Library statistics',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('Library statistics', LibraryStatsSchema),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'put',
    path: '/api/library/{animeId}',
    tags: ['library'],
    summary: 'Follow an anime or change its status',
    security: sessionSecurity,
    request: {
      params: idParam('animeId', 'Anime id'),
      body: { content: jsonContent(UpsertLibraryEntryInputSchema), required: true },
    },
    responses: {
      200: jsonResponse('Saved library entry', SavedLibraryEntrySchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'delete',
    path: '/api/library/{animeId}',
    tags: ['library'],
    summary: 'Remove an anime from the library',
    security: sessionSecurity,
    request: { params: idParam('animeId', 'Anime id') },
    responses: {
      200: jsonResponse('Delete result', DeleteLibraryEntryResultSchema),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'put',
    path: '/api/progress/{episodeId}',
    tags: ['library'],
    summary: 'Write watch progress',
    security: sessionSecurity,
    request: {
      params: idParam('episodeId', 'Episode id'),
      body: { content: jsonContent(UpdateProgressInputSchema), required: true },
    },
    responses: {
      200: jsonResponse('Saved progress', SavedProgressSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  // -------------------------------------------------------------------------
  // Playback
  // -------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/playback/episodes/{episodeId}',
    tags: ['playback'],
    summary: 'Playback source for an episode id',
    security: sessionSecurity,
    request: { params: idParam('episodeId', 'Episode id') },
    responses: {
      200: jsonResponse('Playback state', PlaybackResponseSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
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
      200: jsonResponse('Playback state', PlaybackResponseSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  // -------------------------------------------------------------------------
  // Observability
  // -------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/admin/system/status',
    tags: ['admin', 'observability'],
    summary: 'API, database, Redis, worker, and queue status',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('System status', SystemStatusSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  // -------------------------------------------------------------------------
  // Acquisitions
  // -------------------------------------------------------------------------

  registry.registerPath({
    method: 'post',
    path: '/api/admin/acquisitions',
    tags: ['admin', 'acquisitions'],
    summary: 'Create a download task from a magnet link',
    security: sessionSecurity,
    request: { body: { content: jsonContent(CreateMagnetInputSchema), required: true } },
    responses: {
      201: jsonResponse('Created task', DownloadTaskSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/tasks',
    tags: ['admin', 'acquisitions'],
    summary: 'List download tasks',
    security: sessionSecurity,
    request: { query: TaskListQuerySchema },
    responses: {
      200: jsonResponse('Paginated task list', TaskListSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/tasks/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Get a download task',
    security: sessionSecurity,
    request: { params: idParam('id', 'Task id') },
    responses: {
      200: jsonResponse('Download task', TaskItemSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/admin/tasks/{id}/retry',
    tags: ['admin', 'acquisitions'],
    summary: 'Retry a failed task',
    security: sessionSecurity,
    request: { params: idParam('id', 'Task id') },
    responses: {
      200: jsonResponse('Download task', DownloadTaskSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  for (const action of ['pause', 'resume'] as const) {
    registry.registerPath({
      method: 'post',
      path: `/api/admin/tasks/{id}/${action}`,
      tags: ['admin', 'acquisitions'],
      summary: `${action === 'pause' ? 'Pause' : 'Resume'} a download task`,
      security: sessionSecurity,
      request: { params: idParam('id', 'Task id') },
      responses: {
        200: jsonResponse('Task control result', TaskPauseResultSchema),
        400: BAD_REQUEST,
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NOT_FOUND,
        409: CONFLICT,
      },
    })
  }

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/tasks/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Delete a failed or review task',
    security: sessionSecurity,
    request: { params: idParam('id', 'Task id') },
    responses: {
      200: jsonResponse('Delete result', DeleteResultSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/admin/tasks/{id}/confirm',
    tags: ['admin', 'acquisitions'],
    summary: 'Confirm or correct a task match',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Task id'),
      body: { content: jsonContent(ConfirmMatchInputSchema), required: true },
    },
    responses: {
      200: jsonResponse('Download task', DownloadTaskSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/feeds',
    tags: ['admin', 'acquisitions'],
    summary: 'List RSS feeds',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('RSS feeds', z.array(RssFeedSchema)),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/admin/feeds/sync',
    tags: ['admin', 'acquisitions'],
    summary: 'Queue an RSS sync job',
    security: sessionSecurity,
    request: { body: { content: jsonContent(SyncFeedsInputSchema), required: false } },
    responses: {
      202: jsonResponse('Queued job', RssSyncEnqueueResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/jobs/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Get an RSS sync job',
    security: sessionSecurity,
    request: { params: idParam('id', 'RSS sync job id') },
    responses: {
      200: jsonResponse('RSS sync job', RssSyncJobSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/admin/feeds',
    tags: ['admin', 'acquisitions'],
    summary: 'Create an RSS feed',
    security: sessionSecurity,
    request: { body: { content: jsonContent(CreateFeedInputSchema), required: true } },
    responses: {
      201: jsonResponse('Created RSS feed', RssFeedSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      409: CONFLICT,
    },
  })

  registry.registerPath({
    method: 'patch',
    path: '/api/admin/feeds/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Update an RSS feed',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Feed id'),
      body: { content: jsonContent(UpdateFeedInputSchema), required: true },
    },
    responses: {
      200: jsonResponse('Updated RSS feed', RssFeedSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/feeds/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Delete an RSS feed',
    security: sessionSecurity,
    request: { params: idParam('id', 'Feed id') },
    responses: {
      200: jsonResponse('Delete result', DeleteResultSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/rss/items',
    tags: ['admin', 'acquisitions'],
    summary: 'List RSS items for review',
    security: sessionSecurity,
    request: { query: RssItemListQuerySchema },
    responses: {
      200: jsonResponse('Paginated RSS items', RssItemListSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/admin/rss/items/{id}/bind',
    tags: ['admin', 'acquisitions'],
    summary: 'Bind an RSS item to an anime and episode',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'RSS item id'),
      body: { content: jsonContent(BindRssItemInputSchema), required: true },
    },
    responses: {
      200: jsonResponse('Bound item and task', RssItemBindResultSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/rss/items/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Ignore an RSS item',
    security: sessionSecurity,
    request: { params: idParam('id', 'RSS item id') },
    responses: {
      200: jsonResponse('Delete result', DeleteResultSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/admin/stats',
    tags: ['admin', 'acquisitions'],
    summary: 'Acquisition statistics',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('Acquisition statistics', AcquisitionStatsSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  // -------------------------------------------------------------------------
  // Rooms
  // -------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/rooms',
    tags: ['rooms'],
    summary: 'List open watch rooms',
    security: sessionSecurity,
    responses: {
      200: jsonResponse('Open rooms', z.array(RoomSummarySchema)),
      401: UNAUTHORIZED,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/rooms',
    tags: ['rooms'],
    summary: 'Create a watch room',
    security: sessionSecurity,
    request: { body: { content: jsonContent(CreateRoomInputSchema), required: true } },
    responses: {
      201: jsonResponse('Room snapshot', RoomSnapshotSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/rooms/{id}',
    tags: ['rooms'],
    summary: 'Get a room by id or code',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: jsonResponse('Room snapshot', RoomSnapshotSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/join',
    tags: ['rooms'],
    summary: 'Join a room',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: jsonResponse('Room snapshot', RoomSnapshotSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/leave',
    tags: ['rooms'],
    summary: 'Leave a room',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: jsonResponse('Leave result', RoomLeaveResultSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/close',
    tags: ['rooms'],
    summary: 'Close a room as its host',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: jsonResponse('Room snapshot', RoomSnapshotSchema),
      401: UNAUTHORIZED,
      403: errorResponse('Only the host can close the room'),
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'get',
    path: '/api/rooms/{id}/messages',
    tags: ['rooms'],
    summary: 'List room chat messages',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Room id or four-character code'),
      query: ListMessagesQuerySchema,
    },
    responses: {
      200: jsonResponse('Messages', z.array(RoomMessageSchema)),
      401: UNAUTHORIZED,
      403: errorResponse('Room membership required'),
      404: NOT_FOUND,
    },
  })

  registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/messages',
    tags: ['rooms'],
    summary: 'Post a room chat message',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Room id or four-character code'),
      body: { content: jsonContent(AddMessageInputSchema), required: true },
    },
    responses: {
      201: jsonResponse('Created message', RoomMessageSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: errorResponse('Room membership required'),
      404: NOT_FOUND,
    },
  })

  return registry
}

export interface OpenApiOptions {
  serverUrl?: string
}

export function buildOpenApiDocument(options: OpenApiOptions = {}) {
  const generator = new OpenApiGeneratorV3(buildRegistry().definitions)
  return generator.generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'EasyBangumi API',
      version: '0.1.0',
      description:
        'HTTP API for the EasyBangumi web app. Generated from the NestJS/Zod contract in server/contract; do not edit docs/api/openapi.yaml by hand.',
    },
    servers: [{ url: options.serverUrl ?? 'http://localhost:3000' }],
    tags: [
      { name: 'health' },
      { name: 'auth' },
      { name: 'catalog' },
      { name: 'library' },
      { name: 'playback' },
      { name: 'rooms' },
      { name: 'admin' },
      { name: 'acquisitions' },
      { name: 'observability' },
    ],
  })
}
