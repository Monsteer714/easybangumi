import 'reflect-metadata'
import fastifyCookie from '@fastify/cookie'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { Role } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import { AdminGuard } from './admin.guard'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { LocalModeGuard } from './local-mode'
import { SessionGuard } from './session.guard'

const member: AuthUser = {
  id: 'user-1',
  username: 'alice',
  name: 'Alice',
  role: Role.MEMBER,
}

const admin: AuthUser = {
  id: 'admin-1',
  username: 'admin',
  name: 'Admin',
  role: Role.ADMIN,
}

const validateSession = vi.fn()
const login = vi.fn()
const registerWithInvite = vi.fn()
const createInvite = vi.fn()
const changePassword = vi.fn()
const originalAppMode = env.APP_MODE
let app: NestFastifyApplication

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [AuthController],
    providers: [
      {
        provide: AuthService,
        useValue: { validateSession, login, registerWithInvite, createInvite, changePassword },
      },
      SessionGuard,
      AdminGuard,
      LocalModeGuard,
    ],
  }).compile()

  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await app.register(fastifyCookie)
  app.setGlobalPrefix('api')
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
})

beforeEach(() => {
  env.APP_MODE = 'production'
})

afterAll(async () => {
  env.APP_MODE = originalAppMode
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

describe('GET /api/auth/config', () => {
  it('reports production mode with all capabilities enabled without authentication', async () => {
    env.APP_MODE = 'production'

    const response = await app.inject({ method: 'GET', url: '/api/auth/config' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      mode: 'production',
      registrationEnabled: true,
      inviteCreationEnabled: true,
      passwordChangeEnabled: true,
    })
    expect(validateSession).not.toHaveBeenCalled()
  })

  it('reports local mode with all account mutations disabled', async () => {
    env.APP_MODE = 'local'

    const response = await app.inject({ method: 'GET', url: '/api/auth/config' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      mode: 'local',
      registrationEnabled: false,
      inviteCreationEnabled: false,
      passwordChangeEnabled: false,
    })
  })
})

describe('POST /api/auth/login validation', () => {
  it('accepts admin/admin in local mode and sets the normal session cookie', async () => {
    env.APP_MODE = 'local'
    login.mockResolvedValue({
      user: admin,
      token: 'local-session-token',
      expiresAt: new Date(Date.now() + 60_000),
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(admin)
    expect(login).toHaveBeenCalledWith(
      'admin',
      'admin',
      expect.objectContaining({ ip: expect.any(String) }),
    )
    expect(String(response.headers['set-cookie'])).toContain(
      `${env.SESSION_COOKIE}=local-session-token`,
    )
  })

  it('keeps the 8-character login policy outside local mode', async () => {
    env.APP_MODE = 'production'

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin' },
    })

    expect(response.statusCode).toBe(400)
    expect(login).not.toHaveBeenCalled()
  })

  it('still requires 8 characters for non-admin users in local mode', async () => {
    env.APP_MODE = 'local'

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'short' },
    })

    expect(response.statusCode).toBe(400)
    expect(login).not.toHaveBeenCalled()
  })
})

describe('local mode disabled account mutations', () => {
  beforeEach(() => {
    env.APP_MODE = 'local'
  })

  it('returns 403 for registration before reaching the service', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { code: 'invite-code', username: 'newuser', password: 'password123', name: 'New' },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ message: 'Registration is disabled in local mode' })
    expect(registerWithInvite).not.toHaveBeenCalled()
  })

  it('returns 403 for invite creation before auth guards or the service', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/invites',
      payload: {},
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ message: 'Invite creation is disabled in local mode' })
    expect(validateSession).not.toHaveBeenCalled()
    expect(createInvite).not.toHaveBeenCalled()
  })

  it('returns 403 for password change before body validation or the service', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      payload: { currentPassword: '', newPassword: 'x' },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ message: 'Password change is disabled in local mode' })
    expect(validateSession).not.toHaveBeenCalled()
    expect(changePassword).not.toHaveBeenCalled()
  })

  it('keeps production registration working', async () => {
    env.APP_MODE = 'production'
    const registered: AuthUser = {
      id: 'user-2',
      username: 'newuser',
      name: 'New User',
      role: Role.MEMBER,
    }
    registerWithInvite.mockResolvedValue({
      user: registered,
      token: 'register-token',
      expiresAt: new Date(Date.now() + 60_000),
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        code: 'invite-code',
        username: 'newuser',
        password: 'password123',
        name: 'New User',
      },
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toEqual(registered)
    expect(registerWithInvite).toHaveBeenCalledWith(
      'invite-code',
      'newuser',
      'password123',
      'New User',
      expect.objectContaining({ ip: expect.any(String) }),
    )
  })
})
