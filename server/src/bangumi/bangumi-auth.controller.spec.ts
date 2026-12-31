import 'reflect-metadata'
import fastifyCookie from '@fastify/cookie'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { Role } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthService } from '../auth/auth.service'
import { SessionGuard } from '../auth/session.guard'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import { BangumiAuthController } from './bangumi-auth.controller'
import {
  BangumiOAuthService,
  type BangumiRetryResult,
  type BangumiStartResult,
  type BangumiStatus,
} from './bangumi-oauth.service'

const member: AuthUser = {
  id: 'user-1',
  username: 'alice',
  name: 'Alice',
  role: Role.MEMBER,
}

const start = vi.fn()
const callback = vi.fn()
const status = vi.fn()
const unbind = vi.fn()
const retry = vi.fn()
const validateSession = vi.fn()
let app: NestFastifyApplication

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [BangumiAuthController],
    providers: [
      {
        provide: BangumiOAuthService,
        useValue: { start, callback, status, unbind, retry },
      },
      { provide: AuthService, useValue: { validateSession } },
      SessionGuard,
    ],
  }).compile()

  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await app.register(fastifyCookie)
  app.setGlobalPrefix('api')
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
})

beforeEach(() => {
  start.mockReset()
  callback.mockReset()
  status.mockReset()
  unbind.mockReset()
  retry.mockReset()
  validateSession.mockReset()
})

afterAll(async () => {
  await app.close()
})

const sessionCookie = () => ({ cookie: `${env.SESSION_COOKIE}=session-token` })

describe('BangumiAuthController', () => {
  it.each([
    ['POST', '/api/auth/bangumi/start'],
    ['GET', '/api/auth/bangumi/status'],
    ['POST', '/api/auth/bangumi/unbind'],
    ['POST', '/api/auth/bangumi/retry'],
  ] as const)('requires a session for %s %s', async (method, url) => {
    const response = await app.inject({ method, url })
    expect(response.statusCode).toBe(401)
  })

  it('starts linking and forwards validated returnTo for the current user', async () => {
    validateSession.mockResolvedValue(member)
    const result: BangumiStartResult = { authorizeUrl: 'https://bgm.test/oauth/authorize?state=x' }
    start.mockResolvedValue(result)

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/bangumi/start',
      headers: sessionCookie(),
      payload: { returnTo: '/library?tab=1' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(result)
    expect(start).toHaveBeenCalledWith('user-1', { returnTo: '/library?tab=1' })
  })

  it('defaults an absent start body to an empty object', async () => {
    validateSession.mockResolvedValue(member)
    start.mockResolvedValue({ authorizeUrl: 'https://bgm.test/oauth/authorize?state=x' })

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/bangumi/start',
      headers: sessionCookie(),
    })

    expect(response.statusCode).toBe(200)
    expect(start).toHaveBeenCalledWith('user-1', {})
  })

  it('rejects malformed start payloads with 400', async () => {
    validateSession.mockResolvedValue(member)
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/bangumi/start',
      headers: sessionCookie(),
      payload: { returnTo: 42 },
    })
    expect(response.statusCode).toBe(400)
    expect(start).not.toHaveBeenCalled()
  })

  it('returns status with ISO serialized dates', async () => {
    validateSession.mockResolvedValue(member)
    const lastSyncAt = new Date('2026-12-01T12:00:00.000Z')
    const payload: BangumiStatus = {
      enabled: true,
      linked: true,
      bangumiUsername: 'alice',
      lastSyncAt,
      lastError: null,
      pendingCount: 2,
      failedCount: 1,
      needsReauth: false,
    }
    status.mockResolvedValue(payload)

    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/bangumi/status',
      headers: sessionCookie(),
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ ...payload, lastSyncAt: '2026-12-01T12:00:00.000Z' })
    expect(status).toHaveBeenCalledWith('user-1')
  })

  it('unbinds and retries for the current user', async () => {
    validateSession.mockResolvedValue(member)
    unbind.mockResolvedValue({ ok: true })
    const retryResult: BangumiRetryResult = { requeued: 2 }
    retry.mockResolvedValue(retryResult)

    const unbindResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/bangumi/unbind',
      headers: sessionCookie(),
    })
    expect(unbindResponse.statusCode).toBe(200)
    expect(unbindResponse.json()).toEqual({ ok: true })
    expect(unbind).toHaveBeenCalledWith('user-1')

    const retryResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/bangumi/retry',
      headers: sessionCookie(),
    })
    expect(retryResponse.statusCode).toBe(200)
    expect(retryResponse.json()).toEqual(retryResult)
    expect(retry).toHaveBeenCalledWith('user-1')
  })

  it('handles callback anonymously and passes query values to the service', async () => {
    callback.mockResolvedValue('/?bangumi=error&bangumiError=session')
    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/bangumi/callback?state=state-1&code=code-1&error=access_denied',
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/?bangumi=error&bangumiError=session')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(validateSession).not.toHaveBeenCalled()
    expect(callback).toHaveBeenCalledWith({
      state: 'state-1',
      code: 'code-1',
      error: 'access_denied',
      userId: null,
    })
  })

  it('resolves the callback session user and ignores non-string query values', async () => {
    validateSession.mockResolvedValue(member)
    callback.mockResolvedValue('/library?bangumi=linked')

    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/bangumi/callback?state=a&state=b&code=code-2',
      headers: sessionCookie(),
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/library?bangumi=linked')
    expect(validateSession).toHaveBeenCalledWith('session-token')
    expect(callback).toHaveBeenCalledWith({
      state: undefined,
      code: 'code-2',
      error: undefined,
      userId: 'user-1',
    })
  })

  it('passes null userId when the callback session is stale', async () => {
    validateSession.mockResolvedValue(null)
    callback.mockResolvedValue('/?bangumi=error&bangumiError=session')

    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/bangumi/callback?state=state-1',
      headers: sessionCookie(),
    })

    expect(response.statusCode).toBe(302)
    expect(callback).toHaveBeenCalledWith({
      state: 'state-1',
      code: undefined,
      error: undefined,
      userId: null,
    })
  })
})
