import { ConflictException } from '@nestjs/common'
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BangumiClient } from '../../src/bangumi/bangumi.client'
import type { BangumiOAuthConfig } from '../../src/bangumi/bangumi.config'
import { BangumiOAuthService } from '../../src/bangumi/bangumi-oauth.service'
import { decryptBangumiToken } from '../../src/bangumi/token-crypto'
import type { PrismaService } from '../../src/prisma/prisma.service'
import { createAnime, createPrisma, createUser, fakeJobs, resetDatabase } from './helpers'

let prisma: PrismaService

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function enabledConfig(
  overrides: Partial<Extract<BangumiOAuthConfig, { enabled: true }>> = {},
): Extract<BangumiOAuthConfig, { enabled: true }> {
  return {
    enabled: true,
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'https://easy.example/api/auth/bangumi/callback',
    authorizeUrl: 'https://bgm.test/oauth/authorize',
    tokenUrl: 'https://bgm.test/oauth/access_token',
    apiBaseUrl: 'https://api.bgm.test',
    tokenEncryptionKey: randomBytes(32),
    ...overrides,
  }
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

function createHarness(config: BangumiOAuthConfig = enabledConfig()) {
  const client = createClientMock()
  const jobs = fakeJobs()
  const service = new BangumiOAuthService(prisma, config, client as unknown as BangumiClient, jobs)
  return { service, client, jobs, config }
}

async function createState(
  userId: string,
  overrides: Partial<{ returnTo: string; expiresAt: Date; consumedAt: Date | null }> = {},
): Promise<string> {
  const state = randomBytes(32).toString('base64url')
  await prisma.bangumiOAuthState.create({
    data: {
      stateHash: sha256(state),
      userId,
      returnTo: overrides.returnTo ?? '/library?tab=1',
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60_000),
      consumedAt: overrides.consumedAt ?? null,
    },
  })
  return state
}

function identity(id = 42, username = 'alice', nickname: string | undefined = 'Alice') {
  return { id, username, ...(nickname === undefined ? {} : { nickname }) }
}

beforeAll(async () => {
  prisma = await createPrisma()
})

beforeEach(async () => {
  await resetDatabase(prisma)
})

afterAll(async () => {
  await prisma?.$disconnect()
})

describe('Bangumi OAuth routes persistence', () => {
  it('start stores only a hashed TTL state, prunes expired rows, and enforces ACTIVE conflict', async () => {
    const user = await createUser(prisma)
    await prisma.bangumiOAuthState.create({
      data: {
        stateHash: sha256('expired-state'),
        userId: user.id,
        returnTo: '/',
        expiresAt: new Date(Date.now() - 1_000),
      },
    })
    const { service, client } = createHarness()

    const result = await service.start(user.id, { returnTo: '/library?tab=1' })

    expect(result.authorizeUrl).toContain('https://bgm.test/oauth/authorize?')
    const state = client.buildAuthorizeUrl.mock.calls[0]?.[0].state
    expect(state).toBeTruthy()
    const rows = await prisma.bangumiOAuthState.findMany({ where: { userId: user.id } })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.stateHash).toBe(sha256(state as string))
    expect(rows[0]?.stateHash).not.toBe(state)
    expect(rows[0]?.returnTo).toBe('/library?tab=1')
    expect(rows[0]?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000)

    await prisma.bangumiAccount.create({
      data: {
        userId: user.id,
        bangumiUserId: 42,
        username: 'alice',
        accessTokenCiphertext: 'v1:ciphertext',
        status: 'ACTIVE',
      },
    })
    await expect(service.start(user.id, {})).rejects.toBeInstanceOf(ConflictException)
    expect(await prisma.bangumiOAuthState.count({ where: { userId: user.id } })).toBe(1)

    await prisma.bangumiAccount.update({
      where: { userId: user.id },
      data: { status: 'NEEDS_REAUTH' },
    })
    await expect(service.start(user.id, {})).resolves.toHaveProperty('authorizeUrl')
  })

  it('callback binds a new account with encrypted tokens and reports status counts', async () => {
    const user = await createUser(prisma)
    const state = await createState(user.id)
    const config = enabledConfig()
    const { service, client, jobs } = createHarness(config)
    client.exchangeAuthorizationCode.mockResolvedValue({
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresInSec: 7200,
    })
    client.getCurrentUser.mockResolvedValue(identity())

    const location = await service.callback({ state, code: 'code-1', userId: user.id })

    expect(location).toBe('/library?tab=1&bangumi=linked')
    expect(location).not.toContain('access-secret')
    const account = await prisma.bangumiAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(account).toMatchObject({
      bangumiUserId: 42,
      username: 'alice',
      nickname: 'Alice',
      status: 'ACTIVE',
      lastError: null,
    })
    expect(account.accessTokenCiphertext.startsWith('v1:')).toBe(true)
    expect(account.accessTokenCiphertext).not.toContain('access-secret')
    expect(decryptBangumiToken(account.accessTokenCiphertext, config.tokenEncryptionKey)).toBe(
      'access-secret',
    )
    expect(account.refreshTokenCiphertext?.startsWith('v1:')).toBe(true)
    expect(
      decryptBangumiToken(account.refreshTokenCiphertext as string, config.tokenEncryptionKey),
    ).toBe('refresh-secret')
    expect(account.tokenExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 7_000_000)
    expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    await expect(service.status(user.id)).resolves.toMatchObject({
      enabled: true,
      linked: true,
      bangumiUsername: 'alice',
      pendingCount: 0,
      failedCount: 0,
      needsReauth: false,
    })
  })

  it('callback reauthorization updates tokens, retains pending rows, resets FAILED rows, and enqueues', async () => {
    const user = await createUser(prisma)
    const config = enabledConfig()
    const { service, client, jobs } = createHarness(config)
    const account = await prisma.bangumiAccount.create({
      data: {
        userId: user.id,
        bangumiUserId: 42,
        username: 'old-name',
        accessTokenCiphertext: 'v1:old-access',
        refreshTokenCiphertext: 'v1:old-refresh',
        status: 'NEEDS_REAUTH',
        lastError: 'old error',
      },
    })
    const anime = await createAnime(prisma)
    const failedRow = await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'WATCHING',
        state: 'FAILED',
        attempts: 4,
        lastError: 'failed',
      },
    })
    await prisma.bangumiSyncOutbox.createMany({
      data: [
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'WISH',
          state: 'PENDING',
        },
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'DONE',
          state: 'PROCESSING',
        },
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'DONE',
          state: 'DONE',
        },
        {
          accountId: account.id,
          kind: 'COLLECTION_STATUS',
          animeId: anime.id,
          status: 'WISH',
          state: 'CANCELLED',
        },
      ],
    })
    const state = await createState(user.id)
    client.exchangeAuthorizationCode.mockResolvedValue({
      accessToken: 'new-access',
      expiresInSec: 60,
    })
    client.getCurrentUser.mockResolvedValue(identity(42, 'new-name', 'New Name'))

    const location = await service.callback({ state, code: 'code-2', userId: user.id })

    expect(location).toBe('/library?tab=1&bangumi=reauth')
    const updated = await prisma.bangumiAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(decryptBangumiToken(updated.accessTokenCiphertext, config.tokenEncryptionKey)).toBe(
      'new-access',
    )
    expect(updated.refreshTokenCiphertext).toBe('v1:old-refresh')
    expect(updated.tokenExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 30_000)
    expect(updated).toMatchObject({
      username: 'new-name',
      nickname: 'New Name',
      status: 'ACTIVE',
      lastError: null,
    })
    const reset = await prisma.bangumiSyncOutbox.findUniqueOrThrow({
      where: { seq: failedRow.seq },
    })
    expect(reset).toMatchObject({ state: 'PENDING', attempts: 0, lastError: null })
    const pendingRow = await prisma.bangumiSyncOutbox.findFirstOrThrow({
      where: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        status: 'WISH',
        state: 'PENDING',
      },
    })
    const states = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id },
      orderBy: { seq: 'asc' },
      select: { state: true },
    })
    expect(states.map((row) => row.state)).toEqual([
      'PENDING',
      'PENDING',
      'PROCESSING',
      'DONE',
      'CANCELLED',
    ])
    expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[failedRow.seq], [pendingRow.seq]])
  })

  it('callback rejects a different Bangumi identity and an identity owned by another user without writes', async () => {
    const user = await createUser(prisma)
    const account = await prisma.bangumiAccount.create({
      data: {
        userId: user.id,
        bangumiUserId: 42,
        username: 'alice',
        accessTokenCiphertext: 'v1:original',
        status: 'ACTIVE',
      },
    })
    const { service, client } = createHarness()
    client.exchangeAuthorizationCode.mockResolvedValue({ accessToken: 'new-access' })
    client.getCurrentUser.mockResolvedValue(identity(99, 'someone-else'))

    await expect(
      service.callback({ state: await createState(user.id), code: 'code', userId: user.id }),
    ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=conflict')
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({ accessTokenCiphertext: 'v1:original', bangumiUserId: 42 })

    const fresh = await createUser(prisma)
    client.getCurrentUser.mockResolvedValue(identity(42, 'alice'))
    await expect(
      service.callback({ state: await createState(fresh.id), code: 'code', userId: fresh.id }),
    ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=conflict')
    await expect(
      prisma.bangumiAccount.findUnique({ where: { userId: fresh.id } }),
    ).resolves.toBeNull()
  })

  it('callback rollback keeps account and outbox unchanged when FAILED reset fails', async () => {
    const user = await createUser(prisma)
    const config = enabledConfig()
    const { service, client } = createHarness(config)
    const account = await prisma.bangumiAccount.create({
      data: {
        userId: user.id,
        bangumiUserId: 42,
        username: 'alice',
        accessTokenCiphertext: 'v1:old-access',
        status: 'NEEDS_REAUTH',
        lastError: 'old error',
      },
    })
    const anime = await createAnime(prisma)
    const failed = await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'WATCHING',
        state: 'FAILED',
        attempts: 2,
        lastError: 'failed',
      },
    })
    client.exchangeAuthorizationCode.mockResolvedValue({ accessToken: 'new-access' })
    client.getCurrentUser.mockResolvedValue(identity())

    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION fail_bangumi_outbox_reset_test()
        RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced outbox reset failure';
        END;
        $$ LANGUAGE plpgsql;
      `)
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER fail_bangumi_outbox_reset_test_trigger
        BEFORE UPDATE ON "BangumiSyncOutbox"
        FOR EACH ROW EXECUTE FUNCTION fail_bangumi_outbox_reset_test();
      `)

      await expect(
        service.callback({ state: await createState(user.id), code: 'code', userId: user.id }),
      ).resolves.toBe('/library?tab=1&bangumi=error&bangumiError=save')
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS fail_bangumi_outbox_reset_test_trigger ON "BangumiSyncOutbox"',
      )
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS fail_bangumi_outbox_reset_test()')
    }

    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({
      accessTokenCiphertext: 'v1:old-access',
      status: 'NEEDS_REAUTH',
      lastError: 'old error',
    })
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: failed.seq } }),
    ).resolves.toMatchObject({ state: 'FAILED', attempts: 2, lastError: 'failed' })
  })

  it('callback consumes state before exchange and rejects session mismatch without consumption or replay', async () => {
    const user = await createUser(prisma)
    const state = await createState(user.id)
    const { service, client } = createHarness()

    await expect(service.callback({ state, code: 'code', userId: 'another-user' })).resolves.toBe(
      '/library?tab=1&bangumi=error&bangumiError=session',
    )
    const unconsumed = await prisma.bangumiOAuthState.findUniqueOrThrow({
      where: { stateHash: sha256(state) },
    })
    expect(unconsumed.consumedAt).toBeNull()

    client.exchangeAuthorizationCode.mockRejectedValue(new Error('upstream failed'))
    await expect(service.callback({ state, code: 'code', userId: user.id })).resolves.toBe(
      '/library?tab=1&bangumi=error&bangumiError=exchange',
    )
    const consumed = await prisma.bangumiOAuthState.findUniqueOrThrow({
      where: { stateHash: sha256(state) },
    })
    expect(consumed.consumedAt).not.toBeNull()

    await expect(service.callback({ state, code: 'code', userId: user.id })).resolves.toBe(
      '/?bangumi=error&bangumiError=state',
    )
  })

  it('retry resets FAILED rows only and unbind cascades all account outbox rows', async () => {
    const user = await createUser(prisma)
    const other = await createUser(prisma)
    const account = await prisma.bangumiAccount.create({
      data: {
        userId: user.id,
        bangumiUserId: 42,
        username: 'alice',
        accessTokenCiphertext: 'v1:ciphertext',
        status: 'ACTIVE',
        lastError: 'old failure',
      },
    })
    const otherAccount = await prisma.bangumiAccount.create({
      data: {
        userId: other.id,
        bangumiUserId: 99,
        username: 'bob',
        accessTokenCiphertext: 'v1:other',
        status: 'ACTIVE',
      },
    })
    const anime = await createAnime(prisma)
    const failed = await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'WATCHING',
        state: 'FAILED',
        attempts: 5,
        lastError: 'failed',
      },
    })
    const pending = await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'WISH',
        state: 'PENDING',
      },
    })
    await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'DONE',
        state: 'PROCESSING',
      },
    })
    await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'DONE',
        state: 'DONE',
      },
    })
    await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: account.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'WISH',
        state: 'CANCELLED',
      },
    })
    await prisma.bangumiSyncOutbox.create({
      data: {
        accountId: otherAccount.id,
        kind: 'COLLECTION_STATUS',
        animeId: anime.id,
        status: 'WATCHING',
        state: 'PENDING',
      },
    })
    const { service, jobs } = createHarness()

    await expect(service.retry(user.id)).resolves.toEqual({ requeued: 1 })
    const reset = await prisma.bangumiSyncOutbox.findUniqueOrThrow({
      where: { seq: failed.seq },
    })
    expect(reset).toMatchObject({ state: 'PENDING', attempts: 0, lastError: null })
    expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[failed.seq], [pending.seq]])
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({ lastError: null })
    await expect(service.retry(user.id)).resolves.toEqual({ requeued: 0 })
    expect(jobs.enqueueBangumiSync.mock.calls).toEqual([
      [failed.seq],
      [pending.seq],
      [failed.seq],
      [pending.seq],
    ])

    await expect(service.status(user.id)).resolves.toMatchObject({
      pendingCount: 3,
      failedCount: 0,
    })

    await prisma.bangumiOAuthState.create({
      data: {
        stateHash: sha256('pending-after-unbind'),
        userId: user.id,
        returnTo: '/',
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    await expect(service.unbind(user.id)).resolves.toEqual({ ok: true })
    await expect(
      prisma.bangumiAccount.findUnique({ where: { userId: user.id } }),
    ).resolves.toBeNull()
    expect(await prisma.bangumiOAuthState.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.bangumiSyncOutbox.count({ where: { accountId: account.id } })).toBe(0)
    expect(await prisma.bangumiSyncOutbox.count({ where: { accountId: otherAccount.id } })).toBe(1)
    await expect(service.unbind(user.id)).resolves.toEqual({ ok: true })
  })
})
