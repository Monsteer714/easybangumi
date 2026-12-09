import { z } from 'zod'
import {
  AddMessageInputSchema,
  CreateRoomInputSchema,
  ListMessagesQuerySchema,
  RoomLeaveResultSchema,
  RoomMessageSchema,
  RoomSnapshotSchema,
  RoomSummarySchema,
} from '../schemas/rooms'
import {
  BAD_REQUEST,
  CONFLICT,
  NOT_FOUND,
  UNAUTHORIZED,
  errorResponse,
  idParam,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerRoomsRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/rooms',
    tags: ['rooms'],
    summary: 'List open watch rooms',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Open rooms', z.array(RoomSummarySchema)),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/rooms',
    tags: ['rooms'],
    summary: 'Create a watch room',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(CreateRoomInputSchema), required: true } },
    responses: {
      201: ctx.jsonResponse('Room snapshot', RoomSnapshotSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/rooms/{id}',
    tags: ['rooms'],
    summary: 'Get a room by id or code',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: ctx.jsonResponse('Room snapshot', RoomSnapshotSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/join',
    tags: ['rooms'],
    summary: 'Join a room',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: ctx.jsonResponse('Room snapshot', RoomSnapshotSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
      409: CONFLICT,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/leave',
    tags: ['rooms'],
    summary: 'Leave a room',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: ctx.jsonResponse('Leave result', RoomLeaveResultSchema),
      401: UNAUTHORIZED,
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/close',
    tags: ['rooms'],
    summary: 'Close a room as its host',
    security: sessionSecurity,
    request: { params: idParam('id', 'Room id or four-character code') },
    responses: {
      200: ctx.jsonResponse('Room snapshot', RoomSnapshotSchema),
      401: UNAUTHORIZED,
      403: errorResponse('Only the host can close the room'),
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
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
      200: ctx.jsonResponse('Messages', z.array(RoomMessageSchema)),
      401: UNAUTHORIZED,
      403: errorResponse('Room membership required'),
      404: NOT_FOUND,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/rooms/{id}/messages',
    tags: ['rooms'],
    summary: 'Post a room chat message',
    security: sessionSecurity,
    request: {
      params: idParam('id', 'Room id or four-character code'),
      body: { content: ctx.jsonContent(AddMessageInputSchema), required: true },
    },
    responses: {
      201: ctx.jsonResponse('Created message', RoomMessageSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: errorResponse('Room membership required'),
      404: NOT_FOUND,
    },
  })
}
