import { z } from 'zod'
import {
  AuthConfigSchema,
  AuthUserSchema,
  ChangePasswordInputSchema,
  CreateInviteInputSchema,
  CreatedInviteSchema,
  LoginInputSchema,
  RegisterInputSchema,
  RevokeSessionResultSchema,
  SessionSummarySchema,
} from '../schemas/auth'
import { OkResponseSchema } from '../schemas/common'
import {
  BAD_REQUEST,
  CONFLICT,
  RATE_LIMITED,
  UNAUTHORIZED,
  errorResponse,
  idParam,
  sessionSecurity,
  type ContractContext,
} from '../context'

export function registerAuthRoutes(ctx: ContractContext): void {
  ctx.registry.registerPath({
    method: 'get',
    path: '/api/auth/config',
    tags: ['auth'],
    summary: 'Public mode and capability configuration',
    security: [],
    responses: {
      200: ctx.jsonResponse('Capability configuration', AuthConfigSchema),
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/login',
    tags: ['auth'],
    summary: 'Sign in and set the session cookie',
    security: [],
    request: { body: { content: ctx.jsonContent(LoginInputSchema), required: true } },
    responses: {
      200: ctx.jsonResponse('Authenticated user', AuthUserSchema),
      400: BAD_REQUEST,
      401: errorResponse('Invalid credentials'),
      429: RATE_LIMITED,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/logout',
    tags: ['auth'],
    summary: 'Clear the current session',
    security: [],
    responses: {
      200: ctx.jsonResponse('Session cleared', OkResponseSchema),
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/auth/me',
    tags: ['auth'],
    summary: 'Current session user',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Authenticated user', AuthUserSchema),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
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

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/register',
    tags: ['auth'],
    summary: 'Redeem an invite code and sign in',
    security: [],
    request: { body: { content: ctx.jsonContent(RegisterInputSchema), required: true } },
    responses: {
      201: ctx.jsonResponse('Registered user', AuthUserSchema),
      400: BAD_REQUEST,
      403: errorResponse('Registration is disabled in local mode'),
      409: CONFLICT,
      429: RATE_LIMITED,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/invites',
    tags: ['auth'],
    summary: 'Create an invite code',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(CreateInviteInputSchema), required: false } },
    responses: {
      201: ctx.jsonResponse('Created invite', CreatedInviteSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: errorResponse('Administrator access required; disabled in local mode'),
    },
  })

  ctx.registry.registerPath({
    method: 'get',
    path: '/api/auth/sessions',
    tags: ['auth'],
    summary: 'List active sessions',
    security: sessionSecurity,
    responses: {
      200: ctx.jsonResponse('Active sessions', z.array(SessionSummarySchema)),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'delete',
    path: '/api/auth/sessions/{id}',
    tags: ['auth'],
    summary: 'Revoke a session',
    security: sessionSecurity,
    request: { params: idParam('id', 'Session id') },
    responses: {
      200: ctx.jsonResponse('Revocation result', RevokeSessionResultSchema),
      401: UNAUTHORIZED,
    },
  })

  ctx.registry.registerPath({
    method: 'post',
    path: '/api/auth/change-password',
    tags: ['auth'],
    summary: 'Change the current user password',
    security: sessionSecurity,
    request: { body: { content: ctx.jsonContent(ChangePasswordInputSchema), required: true } },
    responses: {
      200: ctx.jsonResponse('Password changed', OkResponseSchema),
      400: BAD_REQUEST,
      401: UNAUTHORIZED,
      403: errorResponse('Password change is disabled in local mode'),
    },
  })
}
