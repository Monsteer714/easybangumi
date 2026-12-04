import 'reflect-metadata'
import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common'
import { Role } from '@prisma/client'
import type { FastifyRequest } from 'fastify'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import type { PrismaService } from '../prisma/prisma.service'
import { AdminGuard } from './admin.guard'
import { AuthService } from './auth.service'
import { SessionGuard } from './session.guard'

type MockFn = ReturnType<typeof vi.fn>

interface PrismaMock {
  user: {
    findUnique: MockFn
    update: MockFn
    create: MockFn
  }
  session: {
    findUnique: MockFn
    create: MockFn
    update: MockFn
    deleteMany: MockFn
    findMany: MockFn
  }
  invite: {
    findFirst: MockFn
    create: MockFn
    updateMany: MockFn
  }
  $transaction: MockFn
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function createPrismaMock(): PrismaMock {
  const prisma: PrismaMock = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    session: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    invite: {
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  }
  prisma.$transaction.mockImplementation(async (callback: (tx: PrismaMock) => Promise<unknown>) =>
    callback(prisma),
  )
  return prisma
}

function createService(prisma: PrismaMock = createPrismaMock()): AuthService {
  return new AuthService(prisma as unknown as PrismaService)
}

function callArg(mock: MockFn, index = 0): unknown {
  return mock.mock.calls[index]?.[0]
}

function createContext(request: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => undefined,
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext
}

const member: AuthUser = {
  id: 'user-1',
  username: 'alice',
  name: 'Alice',
  role: Role.MEMBER,
}

describe('password hashing', () => {
  it('hashes with Argon2id and verifies only the correct password', async () => {
    const service = createService()

    const hashed = await service.hashPassword('correct horse battery staple')

    expect(hashed).toMatch(/^\$argon2id\$/)
    await expect(service.verifyPassword('correct horse battery staple', hashed)).resolves.toBe(true)
    await expect(service.verifyPassword('wrong password', hashed)).resolves.toBe(false)
  })
})

describe('invite registration', () => {
  it('claims the invite, creates the user, and issues a session without storing the plaintext token', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)

    prisma.invite.findFirst.mockResolvedValue({ id: 'invite-1' })
    prisma.user.findUnique.mockResolvedValue(null)
    prisma.user.create.mockResolvedValue({
      id: 'user-1',
      username: 'newuser',
      name: 'New User',
      role: Role.MEMBER,
    })
    prisma.invite.updateMany.mockResolvedValue({ count: 1 })
    prisma.session.create.mockImplementation(async (args: { data: { expiresAt: Date } }) => ({
      expiresAt: args.data.expiresAt,
    }))

    const result = await service.registerWithInvite(
      'invite-code',
      'NewUser',
      'password123',
      '  New User  ',
      { ip: '127.0.0.1', userAgent: 'vitest' },
    )

    expect(result.user).toEqual({
      id: 'user-1',
      username: 'newuser',
      name: 'New User',
      role: Role.MEMBER,
    })
    expect(result.user).not.toHaveProperty('passwordHash')

    expect(prisma.invite.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          codeHash: sha256('invite-code'),
          usedAt: null,
          usedById: null,
        }),
      }),
    )

    const createUserArgs = callArg(prisma.user.create) as {
      data: { username: string; name: string; passwordHash: string }
    }
    expect(createUserArgs.data.username).toBe('newuser')
    expect(createUserArgs.data.name).toBe('New User')
    expect(createUserArgs.data.passwordHash).toMatch(/^\$argon2id\$/)
    expect(createUserArgs.data.passwordHash).not.toBe('password123')

    expect(prisma.invite.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'invite-1', usedAt: null }),
        data: expect.objectContaining({ usedById: 'user-1' }),
      }),
    )

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now())

    const sessionArgs = callArg(prisma.session.create) as {
      data: { tokenHash: string; userId: string; ip: string | null; userAgent: string | null }
    }
    expect(sessionArgs.data.tokenHash).toBe(sha256(result.token))
    expect(sessionArgs.data.tokenHash).not.toBe(result.token)
    expect(sessionArgs.data.userId).toBe('user-1')
    expect(sessionArgs.data.ip).toBe('127.0.0.1')
    expect(sessionArgs.data.userAgent).toBe('vitest')
  })

  it('rejects an unknown or expired invite without creating a user', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.invite.findFirst.mockResolvedValue(null)

    await expect(
      service.registerWithInvite('INVITE-CODE', 'newuser', 'password123', 'New User'),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST })

    expect(prisma.user.create).not.toHaveBeenCalled()
    expect(prisma.session.create).not.toHaveBeenCalled()
  })

  it('rejects an invalid invite before hashing the password', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    const hashSpy = vi.spyOn(service, 'hashPassword')
    prisma.invite.findFirst.mockResolvedValue(null)

    await expect(
      service.registerWithInvite('BAD-CODE', 'newuser', 'password123', 'New User', {
        ip: '203.0.113.20',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST })

    expect(hashSpy).not.toHaveBeenCalled()
    expect(prisma.user.create).not.toHaveBeenCalled()
  })

  it('does not consume a valid invite when registration fails', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.invite.findFirst.mockResolvedValue({ id: 'invite-1' })
    prisma.user.findUnique.mockResolvedValue({ id: 'existing-user' })

    await expect(
      service.registerWithInvite('VALID-CODE', 'taken', 'password123', 'Taken User', {
        ip: '203.0.113.22',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT })

    expect(prisma.user.create).not.toHaveBeenCalled()
    expect(prisma.invite.updateMany).not.toHaveBeenCalled()
  })

  it('limits registration attempts per IP', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    const hashSpy = vi.spyOn(service, 'hashPassword')
    prisma.invite.findFirst.mockResolvedValue(null)
    const meta = { ip: '203.0.113.21' }

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(
        service.registerWithInvite(
          `BAD-CODE-${attempt}`,
          `newuser${attempt}`,
          'password123',
          'New User',
          meta,
        ),
      ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST })
    }

    await expect(
      service.registerWithInvite('BAD-CODE-LAST', 'newuser-last', 'password123', 'New User', meta),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS })

    expect(prisma.invite.findFirst).toHaveBeenCalledTimes(10)
    expect(hashSpy).not.toHaveBeenCalled()
  })
})

describe('session validation', () => {
  it('returns the user and records last-seen for a live session', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.session.findUnique.mockResolvedValue({
      id: 'session-1',
      expiresAt: new Date(Date.now() + 60_000),
      user: member,
    })
    prisma.session.update.mockResolvedValue({})

    await expect(service.validateSession('plain-token')).resolves.toEqual(member)

    expect(prisma.session.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tokenHash: sha256('plain-token') },
      }),
    )
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { lastSeenAt: expect.any(Date) },
    })
  })

  it('rejects and deletes an expired session', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.session.findUnique.mockResolvedValue({
      id: 'session-2',
      expiresAt: new Date(Date.now() - 1_000),
      user: member,
    })
    prisma.session.deleteMany.mockResolvedValue({ count: 1 })

    await expect(service.validateSession('expired-token')).resolves.toBeNull()

    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { id: 'session-2' } })
    expect(prisma.session.update).not.toHaveBeenCalled()
  })

  it('rejects unknown tokens', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.session.findUnique.mockResolvedValue(null)

    await expect(service.validateSession('unknown-token')).resolves.toBeNull()
  })

  it('does not fail when last-seen tracking fails', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.session.findUnique.mockResolvedValue({
      id: 'session-1',
      expiresAt: new Date(Date.now() + 60_000),
      user: member,
    })
    prisma.session.update.mockRejectedValue(new Error('database unavailable'))

    await expect(service.validateSession('plain-token')).resolves.toEqual(member)
  })
})

describe('login throttling', () => {
  it('blocks the sixth attempt after five failures for the same IP and username', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    const passwordHash = await service.hashPassword('right-password')
    prisma.user.findUnique.mockResolvedValue({
      ...member,
      passwordHash,
    })

    const meta = { ip: '203.0.113.9' }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(service.login('Alice', 'wrong-password', meta)).rejects.toBeInstanceOf(
        UnauthorizedException,
      )
    }

    await expect(service.login('Alice', 'wrong-password', meta)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    })
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(5)
    expect(prisma.session.create).not.toHaveBeenCalled()
  })

  it('uses the same generic error for an unknown user and a wrong password', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    const verifySpy = vi.spyOn(service, 'verifyPassword').mockResolvedValue(false)

    prisma.user.findUnique.mockResolvedValue(null)
    const unknownError = await service.login('missing', 'wrong-password', { ip: '10.0.0.1' }).catch(
      (error: unknown) => error,
    )

    prisma.user.findUnique.mockResolvedValue({
      ...member,
      passwordHash: 'stored-hash',
    })
    const wrongPasswordError = await service
      .login('alice', 'wrong-password', { ip: '10.0.0.2' })
      .catch((error: unknown) => error)

    expect(unknownError).toBeInstanceOf(UnauthorizedException)
    expect(wrongPasswordError).toBeInstanceOf(UnauthorizedException)
    expect((unknownError as UnauthorizedException).message).toBe(
      (wrongPasswordError as UnauthorizedException).message,
    )
    expect(verifySpy).toHaveBeenCalledTimes(2)
  })

  it('limits failures per IP even when the caller varies the username', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    vi.spyOn(service, 'verifyPassword').mockResolvedValue(false)
    prisma.user.findUnique.mockResolvedValue(null)
    const meta = { ip: '203.0.113.30' }

    for (let attempt = 0; attempt < 20; attempt += 1) {
      await expect(service.login(`missing${attempt}`, 'wrong-password', meta)).rejects.toBeInstanceOf(
        UnauthorizedException,
      )
    }

    await expect(service.login('missing-final', 'wrong-password', meta)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    })
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(20)
  })

  it('limits failures per username even when the caller varies the IP', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    vi.spyOn(service, 'verifyPassword').mockResolvedValue(false)
    prisma.user.findUnique.mockResolvedValue(null)

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(
        service.login('shared-name', 'wrong-password', { ip: `198.51.100.${attempt}` }),
      ).rejects.toBeInstanceOf(UnauthorizedException)
    }

    await expect(
      service.login('shared-name', 'wrong-password', { ip: '198.51.100.200' }),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS })
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(10)
  })

  it('counts concurrent attempts before verifying passwords', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    const verifySpy = vi.spyOn(service, 'verifyPassword').mockResolvedValue(false)
    prisma.user.findUnique.mockResolvedValue(null)
    const meta = { ip: '203.0.113.31' }

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        service.login('concurrent-user', 'wrong-password', meta),
      ),
    )

    expect(
      results.filter(
        (result) =>
          result.status === 'rejected' && result.reason instanceof UnauthorizedException,
      ),
    ).toHaveLength(5)
    expect(
      results.filter(
        (result) =>
          result.status === 'rejected' &&
          result.reason instanceof HttpException &&
          result.reason.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
      ),
    ).toHaveLength(1)
    expect(verifySpy).toHaveBeenCalledTimes(5)
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(5)
  })
})

describe('session and invite administration', () => {
  it('creates a human-friendly invite while storing only its hash', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.invite.create.mockResolvedValue({})

    const invite = await service.createInvite('admin-1', 24)

    expect(invite.code).toMatch(/^[A-Z2-9]{10}$/)
    const createArgs = callArg(prisma.invite.create) as {
      data: { codeHash: string; createdById: string }
    }
    expect(createArgs.data.codeHash).toBe(sha256(invite.code))
    expect(createArgs.data.createdById).toBe('admin-1')
    expect(JSON.stringify(createArgs)).not.toContain(invite.code)
  })

  it('lists sessions without token hashes and revokes only the caller own session', async () => {
    const prisma = createPrismaMock()
    const service = createService(prisma)
    prisma.session.findMany.mockResolvedValue([])
    prisma.session.deleteMany.mockResolvedValue({ count: 1 })

    await service.listSessions('user-1')
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-1' }),
        select: expect.not.objectContaining({ tokenHash: true }),
      }),
    )

    await expect(service.revokeSession('user-1', 'session-1')).resolves.toEqual({ revoked: true })
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { id: 'session-1', userId: 'user-1' },
    })
  })
})

describe('SessionGuard', () => {
  it('attaches the user for a valid cookie session', async () => {
    const validateSession = vi.fn().mockResolvedValue(member)
    const guard = new SessionGuard({ validateSession } as unknown as AuthService)
    const request = {
      cookies: { [env.SESSION_COOKIE]: 'plain-token' },
      headers: {},
    } as unknown as FastifyRequest & { user?: AuthUser }

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)

    expect(validateSession).toHaveBeenCalledWith('plain-token')
    expect(request.user).toEqual(member)
  })

  it('falls back to parsing the raw Cookie header when the cookie plugin did not populate cookies', async () => {
    const validateSession = vi.fn().mockResolvedValue(member)
    const guard = new SessionGuard({ validateSession } as unknown as AuthService)
    const request = {
      cookies: undefined,
      headers: { cookie: `other=1; ${env.SESSION_COOKIE}=plain-token` },
    } as unknown as FastifyRequest & { user?: AuthUser }

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)
    expect(validateSession).toHaveBeenCalledWith('plain-token')
  })

  it('rejects a missing cookie without querying the service', async () => {
    const validateSession = vi.fn()
    const guard = new SessionGuard({ validateSession } as unknown as AuthService)
    const request = { cookies: {}, headers: {} } as unknown as FastifyRequest

    await expect(guard.canActivate(createContext(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
    expect(validateSession).not.toHaveBeenCalled()
  })

  it('rejects an invalid session', async () => {
    const validateSession = vi.fn().mockResolvedValue(null)
    const guard = new SessionGuard({ validateSession } as unknown as AuthService)
    const request = {
      cookies: { [env.SESSION_COOKIE]: 'stale-token' },
      headers: {},
    } as unknown as FastifyRequest

    await expect(guard.canActivate(createContext(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
  })
})

describe('AdminGuard', () => {
  it('allows administrators', () => {
    const request = { user: { ...member, role: Role.ADMIN } }
    expect(new AdminGuard().canActivate(createContext(request))).toBe(true)
  })

  it('rejects members and unauthenticated requests', () => {
    const memberGuard = new AdminGuard()
    expect(() => memberGuard.canActivate(createContext({ user: member }))).toThrow(
      ForbiddenException,
    )
    expect(() => memberGuard.canActivate(createContext({ headers: {} }))).toThrow(
      ForbiddenException,
    )
  })
})
