import 'reflect-metadata'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { Role } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { SessionGuard } from './session.guard'

const member: AuthUser = {
  id: 'user-1',
  username: 'alice',
  name: 'Alice',
  role: Role.MEMBER,
}

const validateSession = vi.fn()
let app: NestFastifyApplication

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [AuthController],
    providers: [
      { provide: AuthService, useValue: { validateSession } },
      SessionGuard,
    ],
  }).compile()

  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  app.setGlobalPrefix('api')
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
})

afterAll(async () => {
  await app.close()
})

describe('GET /api/auth/verify', () => {
  it('returns 204 with no body for a valid session cookie', async () => {
    validateSession.mockResolvedValue(member)

    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/verify',
      headers: { cookie: `${env.SESSION_COOKIE}=valid-token` },
    })

    expect(response.statusCode).toBe(204)
    expect(response.body).toBe('')
    expect(validateSession).toHaveBeenCalledWith('valid-token')
  })

  it('returns 401 without a session cookie', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/verify' })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ statusCode: 401, message: 'Authentication required' })
    expect(validateSession).not.toHaveBeenCalled()
  })

  it('returns 401 for a rejected session token', async () => {
    validateSession.mockResolvedValue(null)

    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/verify',
      headers: { cookie: `${env.SESSION_COOKIE}=stale-token` },
    })

    expect(response.statusCode).toBe(401)
    expect(validateSession).toHaveBeenCalledWith('stale-token')
  })
})
