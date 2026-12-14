import {
  BatchTaskResultSetSchema,
  BatchTasksInputSchema,
  ConfirmMatchInputSchema,
  CreateMagnetInputSchema,
  DownloadTaskSchema,
  TaskItemSchema,
  TaskListQuerySchema,
  TaskListSchema,
  TaskPauseResultSchema,
} from '../schemas/acquisitions-tasks'
import { DeleteResultSchema } from '../schemas/common'
import {
  BAD_GATEWAY,
  BAD_REQUEST,
  CONFLICT,
  FORBIDDEN,
  NOT_FOUND,
  UNAUTHORIZED,
  idParam,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerAcquisitionsTasksRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/acquisitions',
    tags: ['admin', 'acquisitions'],
    summary: 'Create a download task from a magnet link',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(CreateMagnetInputSchema), required: true } },
    responses: {
      201: ctx.jsonResponse('Created task', DownloadTaskSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/tasks',
    tags: ['admin', 'acquisitions'],
    summary: 'List download tasks',
    security: sessionSecurity,
    request: { query: TaskListQuerySchema },
    responses: {
      200: ctx.jsonResponse('Paginated task list', TaskListSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/tasks/batch',
    tags: ['admin', 'acquisitions'],
    summary: 'Run a batch action on download tasks',
    security: sessionSecurity,
    request: {
      body: { content: ctx.jsonContent(BatchTasksInputSchema), required: true },
    },
    responses: {
      200: ctx.jsonResponse('Per-task batch results', BatchTaskResultSetSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/admin/tasks/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Get a download task',
    security: sessionSecurity,
    request: { params: idParam('id', 'Task id') },
    responses: {
      200: ctx.jsonResponse('Download task', TaskItemSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/tasks/{id}/retry',
    tags: ['admin', 'acquisitions'],
    summary: 'Retry a failed task',
    security: sessionSecurity,
    request: { params: idParam('id', 'Task id') },
    responses: {
      200: ctx.jsonResponse('Download task', DownloadTaskSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  for (const action of ['pause', 'resume'] as const) {
    ctx.registry.registerPath({
      method: 'post',
      path: `/api/admin/tasks/{id}/${action}`,
      tags: ['admin', 'acquisitions'],
      summary: `${action === 'pause' ? 'Pause' : 'Resume'} a download task`,
      security: sessionSecurity,
      request: { params: idParam('id', 'Task id') },
      responses: {
        200: ctx.jsonResponse('Task control result', TaskPauseResultSchema),
        400: BAD_REQUEST,
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NOT_FOUND,
        409: CONFLICT,
      },
    })
  }

  ctx.registry.registerPath({
    method: 'delete',
    path: '/api/admin/tasks/{id}',
    tags: ['admin', 'acquisitions'],
    summary: 'Delete a download task and remove its torrent',
    security: sessionSecurity,
    request: { params: idParam('id', 'Task id') },
    responses: {
      200: ctx.jsonResponse('Delete result', DeleteResultSchema),
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
      409: CONFLICT,
      502: BAD_GATEWAY,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/admin/tasks/{id}/confirm',
    tags: ['admin', 'acquisitions'],
    summary: 'Confirm or correct a task match',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Task id'),
      body: { content: ctx.jsonContent(ConfirmMatchInputSchema), required: true },
    },
    responses: {
      200: ctx.jsonResponse('Download task', DownloadTaskSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: FORBIDDEN,
      404: NOT_FOUND,
    },
  })
}
