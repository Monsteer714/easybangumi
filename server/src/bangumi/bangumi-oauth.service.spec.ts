import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobsPort } from '../jobs/contracts'
import type { PrismaService } from '../prisma/prisma.service'
import type { BangumiClient } from './bangumi.client'
import type { BangumiOAuthConfig } from './bangumi.config'
import { isSafeBangumiReturnTo } from './bangumi-auth.dto'
import { BangumiOAuthService } from './bangumi-oauth.service'
import { decryptBangumiToken } from './token-crypto'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function enabledConfig(
  overrides: Partial<Extract<BangumiOAuthConfig, { enabled: true }>> = {},
): BangumiOAuthConfig {
  return {
    enabled: true,
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'https://easy.example/api/auth/bangumi/callback',
    authorizeUrl: 'https://bgm.test/oauth/authorize',
    tokenUrl: 'https://bgm.test/oauth/access_token',
    apiBaseUrl: 'https://api.bgm.test',
    tokenEncryptionKey: Buffer.alloc(32, 3),
    ...overrides,
  }
}

function createPrismaMock() {
  const prisma = {
    bangumiAccount: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    bangumiOAuthState: {
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    bangumiSyncOutbox: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
  }
  prisma.$transaction.mockImplementation(async (callback: (tx: typeof prisma) => unknown) =>
    callback(prisma),
  )
  prisma.bangumiAccount.findUnique.mockResolvedValue(null)
  prisma.bangumiAccount.create.mockResolvedValue({})
  prisma.bangumiAccount.update.mockResolvedValue({})
  prisma.bangumiAccount.deleteMany.mockResolvedValue({ count: 0 })
  prisma.bangumiOAuthState.findUnique.mockResolvedValue(null)
  prisma.bangumiOAuthState.create.mockResolvedValue({})
  prisma.bangumiOAuthState.updateMany.mockResolvedValue({ count: 1 })
  prisma.bangumiOAuthState.deleteMany.mockResolvedValue({ count: 0 })
  prisma.bangumiSyncOutbox.findMany.mockResolvedValue([])
  prisma.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 0 })
  prisma.bangumiSyncOutbox.count.mockResolvedValue(0)
  return prisma
}

function createClientMock() {
  return {
    buildAuthorizeUrl: vi.fn(
      (input: { authorizeUrl: string; state: string }) =>
        `${input.authorizeUrl}?response_type=code&state=${encodeURIComponent(input.state)}`,
    ),
    exchangeAuthorizationCode: vi.fn(),
    getCurrentUser: vi.fn(),
  }
}

function createJobsMock() {
  return { enqueueBangumiSync: vi.fn(async (_outboxId: number): Promise<void> => undefined) }
}

describe('BangumiOAuthService', () => {
  let prisma: ReturnType<typeof createPrismaMock>
  let client: ReturnType<typeof createClientMock>
  let jobs: ReturnType<typeof createJobsMock>
  let config: BangumiOAuthConfig
  let service: BangumiOAuthService

  function build(): BangumiOAuthService {
    return new BangumiOAuthService(
      prisma as unknown as PrismaService,
      config,
      client as unknown as BangumiClient,
      jobs as unknown as JobsPort,
    )
  }

  function mockValidState(
    overrides: Partial<{
      userId: string
      returnTo: string
      expiresAt: Date
      consumedAt: Date | null
    }> = {},
  ) {
    prisma.bangumiOAuthState.findUnique.mockResolvedValue({
      userId: 'user-1',
      returnTo: '/library?tab=1&bangumi=old&bangumiError=old#top',
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
      ...overrides,
    })
  }

  function mockTokensAndUser(
    tokens: Record<string, unknown> = {
      accessToken: 'access-token-secret',
      refreshToken: 'refresh-token-secret',
      expiresInSec: 3600,
    },
    user: Record<string, unknown> = { id: 42, username: 'alice', nickname: 'Alice' },
  ) {
    client.exchangeAuthorizationCode.mockResolvedValue(tokens)
    client.getCurrentUser.mockResolvedValue(user)
  }

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    prisma = createPrismaMock()
    client = createClientMock()
    jobs = createJobsMock()
    config = enabledConfig()
    service = build()
  })

  describe('returnTo validation', () => {
    it('accepts safe same-origin relative paths and rejects external/control paths', () => {
      expect(isSafeBangumiReturnTo('/')).toBe(true)
      expect(isSafeBangumiReturnTo('/library?tab=1#top')).toBe(true)
      for (const value of [
        '',
        'library',
        'https://evil.example/library',
        '//evil.example/library',
        '/.//evil.example/library',
        '/a/../..//evil.example/library',
        '/\\evil',
        '/line\nbreak',
        '/tab\tpath',
        `/${'a'.repeat(2048)}`,
      ]) {
        expect(isSafeBangumiReturnTo(value)).toBe(false)
      }
    })
  })

  describe('start', () => {
    it('rejects when OAuth is disabled before validating input or touching DB', async () => {
      config = { enabled: false }
      service = build()
      await expect(service.start('user-1', { returnTo: 'invalid' })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      )
      expect(prisma.bangumiAccount.findUnique).not.toHaveBeenCalled()
      expect(prisma.bangumiOAuthState.create).not.toHaveBeenCalled()
    })

    it.each([
      ['https://evil.example/'],
      ['//evil.example/'],
      ['/.//evil.example/'],
      ['library'],
      ['/\\evil'],
      ['/bad\npath'],
      [''],
    ])('rejects invalid returnTo: %s', async (returnTo) => {
      await expect(service.start('user-1', { returnTo })).rejects.toBeInstanceOf(
        BadRequestException,
      )
      expect(prisma.bangumiOAuthState.create).not.toHaveBeenCalled()
    })

    it('rejects starting while an ACTIVE account is linked', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ status: 'ACTIVE' })
      await expect(service.start('user-1', {})).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.bangumiOAuthState.create).not.toHaveBeenCalled()
      expect(client.buildAuthorizeUrl).not.toHaveBeenCalled()
    })

    it('creates a hashed 10-minute state and returns the authorize URL', async () => {
      const before = Date.now()
      const result = await service.start('user-1', { returnTo: '/library?tab=1' })

      const urlInput = client.buildAuthorizeUrl.mock.calls[0]?.[0]
      expect(urlInput).toMatchObject({
        clientId: 'client-id',
        redirectUri: 'https://easy.example/api/auth/bangumi/callback',
        authorizeUrl: 'https://bgm.test/oauth/authorize',
        state: expect.any(String),
      })
      const state = urlInput?.state ?? ''
      expect(state.length).toBeGreaterThanOrEqual(40)
      expect(result.authorizeUrl).toContain(`state=${encodeURIComponent(state)}`)
      const stored = prisma.bangumiOAuthState.create.mock.calls[0]?.[0].data
      expect(stored).toMatchObject({
        stateHash: sha256(state),
        userId: 'user-1',
        returnTo: '/library?tab=1',
      })
      expect(stored.stateHash).not.toBe(state)
      expect(stored.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 10 * 60_000 - 1_000)
      expect(stored.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 10 * 60_000 + 1_000)
      expect(prisma.bangumiOAuthState.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: expect.any(Date) } },
      })
    })

    it('defaults returnTo to / and allows reauthorization for NEEDS_REAUTH accounts', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ status: 'NEEDS_REAUTH' })
      await service.start('user-1', {})
      expect(prisma.bangumiOAuthState.create.mock.calls[0]?.[0].data.returnTo).toBe('/')
      expect(prisma.bangumiAccount.findUnique).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        select: { status: true },
      })
    })
  })

  describe('callback', () => {
    it('redirects with disabled when OAuth is disabled and leaves state untouched', async () => {
      config = { enabled: false }
      service = build()
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/?bangumi=error&bangumiError=disabled')
      expect(prisma.bangumiOAuthState.findUnique).not.toHaveBeenCalled()
    })

    it('redirects with state when state is missing, unknown, consumed, or expired', async () => {
      await expect(service.callback({ userId: 'user-1' })).resolves.toBe(
        '/?bangumi=error&bangumiError=state',
      )
      expect(prisma.bangumiOAuthState.findUnique).not.toHaveBeenCalled()

      prisma.bangumiOAuthState.findUnique.mockResolvedValue(null)
      await expect(service.callback({ state: 'unknown', userId: 'user-1' })).resolves.toBe(
        '/?bangumi=error&bangumiError=state',
      )

      mockValidState({ consumedAt: new Date() })
      await expect(service.callback({ state: 'state', userId: 'user-1' })).resolves.toBe(
        '/?bangumi=error&bangumiError=state',
      )

      mockValidState({ expiresAt: new Date(Date.now() - 1) })
      await expect(service.callback({ state: 'state', userId: 'user-1' })).resolves.toBe(
        '/?bangumi=error&bangumiError=state',
      )
      expect(prisma.bangumiOAuthState.updateMany).not.toHaveBeenCalled()
    })

    it('redirects with session without consuming state when session is missing or mismatched', async () => {
      mockValidState()
      await expect(service.callback({ state: 'state', userId: null })).resolves.toBe(
        '/library?tab=1&bangumi=error&bangumiError=session#top',
      )
      await expect(service.callback({ state: 'state', userId: 'other-user' })).resolves.toBe(
        '/library?tab=1&bangumi=error&bangumiError=session#top',
      )
      expect(prisma.bangumiOAuthState.updateMany).not.toHaveBeenCalled()
      expect(client.exchangeAuthorizationCode).not.toHaveBeenCalled()
    })

    it('treats a lost atomic state consumption race as an invalid state', async () => {
      mockValidState()
      prisma.bangumiOAuthState.updateMany.mockResolvedValue({ count: 0 })
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/?bangumi=error&bangumiError=state')
      expect(client.exchangeAuthorizationCode).not.toHaveBeenCalled()
    })

    it.each([
      ['access_denied', 'denied'],
      ['server_error', 'provider'],
    ])('maps provider error %s to %s', async (providerError, code) => {
      mockValidState()
      await expect(
        service.callback({ state: 'state', error: providerError, userId: 'user-1' }),
      ).resolves.toBe(`/library?tab=1&bangumi=error&bangumiError=${code}#top`)
      expect(prisma.bangumiOAuthState.updateMany).toHaveBeenCalledWith({
        where: {
          stateHash: sha256('state'),
          userId: 'user-1',
          consumedAt: null,
          expiresAt: { gt: expect.any(Date) },
        },
        data: { consumedAt: expect.any(Date) },
      })
      expect(client.exchangeAuthorizationCode).not.toHaveBeenCalled()
    })

    it('maps missing code, token exchange failure, and /v0/me failure to exchange', async () => {
      mockValidState()
      await expect(service.callback({ state: 'state', userId: 'user-1' })).resolves.toBe(
        '/library?tab=1&bangumi=error&bangumiError=exchange#top',
      )

      client.exchangeAuthorizationCode.mockRejectedValue(new Error('upstream down'))
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=exchange#top')

      client.exchangeAuthorizationCode.mockResolvedValue({ accessToken: 'access' })
      client.getCurrentUser.mockRejectedValue(new Error('bad me'))
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=exchange#top')
      expect(prisma.bangumiAccount.create).not.toHaveBeenCalled()
    })

    it('creates an ACTIVE account with encrypted tokens on first bind', async () => {
      mockValidState()
      mockTokensAndUser()

      const location = await service.callback({
        state: 'state',
        code: 'auth-code',
        userId: 'user-1',
      })

      expect(location).toBe('/library?tab=1&bangumi=linked#top')
      expect(location).not.toContain('access-token-secret')
      expect(location).not.toContain('refresh-token-secret')
      expect(client.exchangeAuthorizationCode).toHaveBeenCalledWith({
        code: 'auth-code',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'https://easy.example/api/auth/bangumi/callback',
        tokenUrl: 'https://bgm.test/oauth/access_token',
      })
      expect(client.getCurrentUser).toHaveBeenCalledWith('access-token-secret')
      const data = prisma.bangumiAccount.create.mock.calls[0]?.[0].data
      expect(data).toMatchObject({
        userId: 'user-1',
        bangumiUserId: 42,
        username: 'alice',
        nickname: 'Alice',
        status: 'ACTIVE',
      })
      expect(data.accessTokenCiphertext).not.toContain('access-token-secret')
      expect(data.accessTokenCiphertext.startsWith('v1:')).toBe(true)
      if (config.enabled) {
        expect(decryptBangumiToken(data.accessTokenCiphertext, config.tokenEncryptionKey)).toBe(
          'access-token-secret',
        )
        expect(decryptBangumiToken(data.refreshTokenCiphertext, config.tokenEncryptionKey)).toBe(
          'refresh-token-secret',
        )
      }
      expect(data.tokenExpiresAt.getTime()).toBeGreaterThan(Date.now() + 3_500_000)
      expect(prisma.bangumiAccount.findUnique).toHaveBeenCalledWith({
        where: { bangumiUserId: 42 },
        select: { id: true },
      })
    })

    it('stores null refresh/expiry when the token response omits them', async () => {
      mockValidState()
      mockTokensAndUser({ accessToken: 'access-only' }, { id: 7, username: 'bob' })

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=linked#top')
      expect(prisma.bangumiAccount.create.mock.calls[0]?.[0].data).toMatchObject({
        refreshTokenCiphertext: null,
        tokenExpiresAt: null,
        nickname: null,
      })
    })

    it('updates same-account tokens, preserves pending rows, resets FAILED rows, and enqueues them', async () => {
      mockValidState()
      mockTokensAndUser(
        { accessToken: 'new-access', expiresInSec: 120 },
        { id: 42, username: 'alice-new', nickname: 'New Alice' },
      )
      const existing = {
        id: 'acct-1',
        bangumiUserId: 42,
        refreshTokenCiphertext: 'v1:old-refresh-ciphertext',
      }
      prisma.bangumiAccount.findUnique.mockImplementation(
        async (args: { where: Record<string, unknown> }) =>
          'userId' in args.where ? existing : null,
      )
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([
        { seq: 9, state: 'FAILED' },
        { seq: 1, state: 'PENDING' },
        { seq: 5, state: 'FAILED' },
      ])
      prisma.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 2 })

      const location = await service.callback({
        state: 'state',
        code: 'code',
        userId: 'user-1',
      })

      expect(location).toBe('/library?tab=1&bangumi=reauth#top')
      expect(prisma.bangumiAccount.create).not.toHaveBeenCalled()
      const update = prisma.bangumiAccount.update.mock.calls[0]?.[0]
      expect(update.where).toEqual({ id: 'acct-1' })
      expect(update.data).toMatchObject({
        username: 'alice-new',
        nickname: 'New Alice',
        refreshTokenCiphertext: 'v1:old-refresh-ciphertext',
        status: 'ACTIVE',
        lastError: null,
      })
      expect(update.data.accessTokenCiphertext.startsWith('v1:')).toBe(true)
      expect(prisma.bangumiSyncOutbox.findMany).toHaveBeenCalledWith({
        where: { accountId: 'acct-1', state: { in: ['PENDING', 'FAILED'] } },
        select: { seq: true, state: true },
        orderBy: { seq: 'asc' },
      })
      expect(prisma.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith({
        where: { accountId: 'acct-1', state: 'FAILED' },
        data: {
          state: 'PENDING',
          attempts: 0,
          nextAttemptAt: expect.any(Date),
          lastError: null,
        },
      })
      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[1], [5], [9]])
    })

    it('updates refresh token when reauthorization returns one and skips reset when no FAILED rows', async () => {
      mockValidState()
      mockTokensAndUser(
        { accessToken: 'new-access', refreshToken: 'new-refresh', expiresInSec: 60 },
        { id: 42, username: 'alice' },
      )
      const existing = {
        id: 'acct-1',
        bangumiUserId: 42,
        refreshTokenCiphertext: 'v1:old-refresh-ciphertext',
      }
      prisma.bangumiAccount.findUnique.mockImplementation(
        async (args: { where: Record<string, unknown> }) =>
          'userId' in args.where ? existing : null,
      )

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=reauth#top')
      const data = prisma.bangumiAccount.update.mock.calls[0]?.[0].data
      expect(data.refreshTokenCiphertext).not.toBe('v1:old-refresh-ciphertext')
      expect(prisma.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
      expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('enqueues existing PENDING rows on reauthorization without resetting them', async () => {
      mockValidState()
      mockTokensAndUser({ accessToken: 'new-access' }, { id: 42, username: 'alice' })
      prisma.bangumiAccount.findUnique.mockResolvedValue({
        id: 'acct-1',
        bangumiUserId: 42,
        refreshTokenCiphertext: null,
      })
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([{ seq: 4, state: 'PENDING' }])

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=reauth#top')
      expect(prisma.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[4]])
    })

    it('returns conflict without writes when a different Bangumi user is linked to the current user', async () => {
      mockValidState()
      mockTokensAndUser({ accessToken: 'new-access' }, { id: 99, username: 'other' })
      prisma.bangumiAccount.findUnique.mockResolvedValue({
        id: 'acct-1',
        bangumiUserId: 42,
        refreshTokenCiphertext: null,
      })

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=conflict#top')
      expect(prisma.bangumiAccount.update).not.toHaveBeenCalled()
      expect(prisma.bangumiAccount.create).not.toHaveBeenCalled()
      expect(prisma.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
      expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('returns conflict without writes when the Bangumi user is linked to another local user', async () => {
      mockValidState()
      mockTokensAndUser({ accessToken: 'access' }, { id: 42, username: 'alice' })
      prisma.bangumiAccount.findUnique.mockImplementation(
        async (args: { where: Record<string, unknown> }) =>
          'userId' in args.where ? null : { id: 'other-account' },
      )

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=conflict#top')
      expect(prisma.bangumiAccount.create).not.toHaveBeenCalled()
      expect(prisma.bangumiAccount.update).not.toHaveBeenCalled()
    })

    it('maps unique constraint races to conflict and other persistence errors to save', async () => {
      mockValidState()
      mockTokensAndUser()
      prisma.$transaction.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      )
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=conflict#top')

      prisma.$transaction.mockRejectedValueOnce(new Error('database down'))
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=save#top')
    })

    it('maps token encryption failures to save without touching the database', async () => {
      mockValidState()
      mockTokensAndUser()
      config = enabledConfig({ tokenEncryptionKey: Buffer.alloc(31, 1) })
      service = build()

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=save#top')
      expect(prisma.$transaction).not.toHaveBeenCalled()
      expect(prisma.bangumiAccount.create).not.toHaveBeenCalled()
    })

    it('falls back to / when a stored returnTo is unsafe and handles malformed stored values', async () => {
      mockValidState({ returnTo: '//evil.example/path' })
      mockTokensAndUser()
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/?bangumi=linked')

      mockValidState({ returnTo: '/.//evil.example/path' })
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/?bangumi=linked')

      mockValidState({ returnTo: '/library/../..//evil.example/path' })
      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/?bangumi=linked')
    })

    it('returns reauth success even when best-effort enqueue fails', async () => {
      mockValidState()
      mockTokensAndUser({ accessToken: 'new-access' }, { id: 42, username: 'alice' })
      prisma.bangumiAccount.findUnique.mockResolvedValue({
        id: 'acct-1',
        bangumiUserId: 42,
        refreshTokenCiphertext: null,
      })
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([{ seq: 3, state: 'FAILED' }])
      prisma.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 1 })
      jobs.enqueueBangumiSync.mockRejectedValue(new Error('redis down'))

      await expect(
        service.callback({ state: 'state', code: 'code', userId: 'user-1' }),
      ).resolves.toBe('/library?tab=1&bangumi=reauth#top')
    })
  })

  describe('status', () => {
    it('returns enabled false with unlinked defaults', async () => {
      config = { enabled: false }
      service = build()
      prisma.bangumiAccount.findUnique.mockResolvedValue(null)
      await expect(service.status('user-1')).resolves.toEqual({
        enabled: false,
        linked: false,
        bangumiUsername: null,
        lastSyncAt: null,
        lastError: null,
        pendingCount: 0,
        failedCount: 0,
        needsReauth: false,
      })
      expect(prisma.bangumiSyncOutbox.count).not.toHaveBeenCalled()
    })

    it('returns linked ACTIVE fields and pending/processing vs failed counts', async () => {
      const lastSyncAt = new Date('2026-12-01T00:00:00.000Z')
      prisma.bangumiAccount.findUnique.mockResolvedValue({
        id: 'acct-1',
        username: 'alice',
        lastSyncAt,
        lastError: 'last failure',
        status: 'ACTIVE',
      })
      prisma.bangumiSyncOutbox.count.mockResolvedValueOnce(3).mockResolvedValueOnce(1)

      await expect(service.status('user-1')).resolves.toEqual({
        enabled: true,
        linked: true,
        bangumiUsername: 'alice',
        lastSyncAt,
        lastError: 'last failure',
        pendingCount: 3,
        failedCount: 1,
        needsReauth: false,
      })
      expect(prisma.bangumiSyncOutbox.count).toHaveBeenNthCalledWith(1, {
        where: { accountId: 'acct-1', state: { in: ['PENDING', 'PROCESSING'] } },
      })
      expect(prisma.bangumiSyncOutbox.count).toHaveBeenNthCalledWith(2, {
        where: { accountId: 'acct-1', state: 'FAILED' },
      })
    })

    it('keeps truthful linked NEEDS_REAUTH fields when OAuth is disabled', async () => {
      config = { enabled: false }
      service = build()
      prisma.bangumiAccount.findUnique.mockResolvedValue({
        id: 'acct-1',
        username: 'alice',
        lastSyncAt: null,
        lastError: null,
        status: 'NEEDS_REAUTH',
      })
      await expect(service.status('user-1')).resolves.toMatchObject({
        enabled: false,
        linked: true,
        needsReauth: true,
      })
    })
  })

  describe('unbind', () => {
    it('deletes the local account and pending OAuth states even when OAuth is disabled', async () => {
      config = { enabled: false }
      service = build()
      prisma.bangumiAccount.deleteMany.mockResolvedValue({ count: 1 })
      await expect(service.unbind('user-1')).resolves.toEqual({ ok: true })
      expect(prisma.bangumiAccount.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      })
      expect(prisma.bangumiOAuthState.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      })
    })
  })

  describe('retry', () => {
    it('rejects when OAuth is disabled before querying the account', async () => {
      config = { enabled: false }
      service = build()
      await expect(service.retry('user-1')).rejects.toBeInstanceOf(ServiceUnavailableException)
      expect(prisma.bangumiAccount.findUnique).not.toHaveBeenCalled()
    })

    it('rejects unlinked and NEEDS_REAUTH accounts', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue(null)
      await expect(service.retry('user-1')).rejects.toBeInstanceOf(NotFoundException)

      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1', status: 'NEEDS_REAUTH' })
      await expect(service.retry('user-1')).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('resets FAILED rows, clears account.lastError, and enqueues PENDING plus reset rows', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1', status: 'ACTIVE' })
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([
        { seq: 3, state: 'FAILED' },
        { seq: 1, state: 'PENDING' },
        { seq: 7, state: 'FAILED' },
      ])
      prisma.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 2 })
      prisma.bangumiAccount.update.mockResolvedValue({})

      await expect(service.retry('user-1')).resolves.toEqual({ requeued: 2 })
      expect(prisma.bangumiSyncOutbox.findMany).toHaveBeenCalledWith({
        where: { accountId: 'acct-1', state: { in: ['PENDING', 'FAILED'] } },
        select: { seq: true, state: true },
        orderBy: { seq: 'asc' },
      })
      expect(prisma.bangumiSyncOutbox.updateMany).toHaveBeenCalledWith({
        where: { accountId: 'acct-1', state: 'FAILED' },
        data: {
          state: 'PENDING',
          attempts: 0,
          nextAttemptAt: expect.any(Date),
          lastError: null,
        },
      })
      expect(prisma.bangumiAccount.update).toHaveBeenCalledWith({
        where: { id: 'acct-1' },
        data: { lastError: null },
      })
      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[1], [3], [7]])
    })

    it('returns zero without mutations when there are no rows', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1', status: 'ACTIVE' })
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([])

      await expect(service.retry('user-1')).resolves.toEqual({ requeued: 0 })
      expect(prisma.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
      expect(prisma.bangumiAccount.update).not.toHaveBeenCalled()
      expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('enqueues existing PENDING rows with requeued zero when no FAILED rows exist', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1', status: 'ACTIVE' })
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([{ seq: 4, state: 'PENDING' }])

      await expect(service.retry('user-1')).resolves.toEqual({ requeued: 0 })
      expect(prisma.bangumiSyncOutbox.updateMany).not.toHaveBeenCalled()
      expect(prisma.bangumiAccount.update).not.toHaveBeenCalled()
      expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[4]])
    })

    it('still returns the requeued count when enqueue fails synchronously or asynchronously', async () => {
      prisma.bangumiAccount.findUnique.mockResolvedValue({ id: 'acct-1', status: 'ACTIVE' })
      prisma.bangumiSyncOutbox.findMany.mockResolvedValue([
        { seq: 5, state: 'FAILED' },
        { seq: 6, state: 'FAILED' },
      ])
      prisma.bangumiSyncOutbox.updateMany.mockResolvedValue({ count: 2 })
      jobs.enqueueBangumiSync.mockRejectedValueOnce(new Error('redis down'))
      jobs.enqueueBangumiSync.mockImplementationOnce(() => {
        throw new Error('redis down synchronously')
      })

      await expect(service.retry('user-1')).resolves.toEqual({ requeued: 2 })
      expect(jobs.enqueueBangumiSync).toHaveBeenCalledTimes(2)
    })
  })
})
