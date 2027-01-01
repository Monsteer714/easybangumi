import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACCESS_TOKEN_DECRYPT_REASON,
  STALE_PROCESSING_MAX_REASON,
  STALE_PROCESSING_RETRY_REASON,
  BangumiSyncService,
  MISSING_SUBJECT_MAPPING_REASON,
} from '../../src/bangumi/bangumi-sync.service'
import {
  BangumiHttpError,
  type BangumiClient,
  type BangumiEpisodeWatchedInput,
  type BangumiRefreshTokenInput,
  type BangumiTokenResponse,
  type BangumiUpsertCollectionInput,
} from '../../src/bangumi/bangumi.client'
import type { BangumiOAuthConfig } from '../../src/bangumi/bangumi.config'
import { decryptBangumiToken, encryptBangumiToken } from '../../src/bangumi/token-crypto'
import type { JobsPort } from '../../src/jobs/contracts'
import { LibraryService } from '../../src/library/library.service'
import type { PrismaService } from '../../src/prisma/prisma.service'
import {
  createAnime,
  createEpisode,
  createPrisma,
  createUser,
  fakeJobs,
  resetDatabase,
} from './helpers'

const NOW = new Date('2027-01-01T12:00:00.000Z')
const KEY = Buffer.alloc(32, 11)

let prisma: PrismaService

function encrypt(value: string): string {
  return encryptBangumiToken(value, KEY)
}

function decrypt(value: string | null): string {
  if (value === null) throw new Error('ciphertext is null')
  return decryptBangumiToken(value, KEY)
}

function enabledConfig(): BangumiOAuthConfig {
  return {
    enabled: true,
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'http://127.0.0.1:8080/api/auth/bangumi/callback',
    authorizeUrl: 'https://bgm.test/oauth/authorize',
    tokenUrl: 'https://bgm.test/oauth/access_token',
    apiBaseUrl: 'https://api.bgm.test',
    tokenEncryptionKey: KEY,
  }
}

function createClient() {
  return {
    upsertCollection: vi.fn(
      async (_input: BangumiUpsertCollectionInput): Promise<void> => undefined,
    ),
    markEpisodeWatched: vi.fn(
      async (_input: BangumiEpisodeWatchedInput): Promise<void> => undefined,
    ),
    refreshAccessToken: vi.fn(
      async (_input: BangumiRefreshTokenInput): Promise<BangumiTokenResponse> => ({
        accessToken: 'unused',
      }),
    ),
  }
}

function createSyncHarness() {
  const client = createClient()
  const jobs = fakeJobs()
  const service = new BangumiSyncService(
    prisma,
    enabledConfig(),
    client as unknown as BangumiClient,
    jobs,
  )
  return { service, client, jobs }
}

async function seedAccount(
  overrides: {
    bangumiUserId?: number
    accessTokenCiphertext?: string
    refreshTokenCiphertext?: string | null
    tokenExpiresAt?: Date | null
    status?: 'ACTIVE' | 'NEEDS_REAUTH'
    lastError?: string | null
  } = {},
) {
  const user = await createUser(prisma)
  const account = await prisma.bangumiAccount.create({
    data: {
      userId: user.id,
      bangumiUserId: overrides.bangumiUserId ?? 7001,
      username: 'linked-user',
      accessTokenCiphertext: overrides.accessTokenCiphertext ?? encrypt('access-token'),
      refreshTokenCiphertext:
        overrides.refreshTokenCiphertext === undefined
          ? encrypt('refresh-token')
          : overrides.refreshTokenCiphertext,
      tokenExpiresAt:
        overrides.tokenExpiresAt === undefined
          ? new Date(NOW.getTime() + 3_600_000)
          : overrides.tokenExpiresAt,
      status: overrides.status ?? 'ACTIVE',
      lastError: overrides.lastError ?? null,
    },
  })
  return { user, account }
}

async function seedMappings(
  options: { bangumiId?: number | null; bangumiEpisodeId?: number | null } = {},
) {
  const anime = await createAnime(prisma, {
    bangumiId: options.bangumiId === undefined ? 400602 : options.bangumiId,
  })
  const episode = await createEpisode(prisma, {
    animeId: anime.id,
    number: 1,
    bangumiEpisodeId: options.bangumiEpisodeId === undefined ? 5001 : options.bangumiEpisodeId,
  })
  return { anime, episode }
}

function createOutbox(data: {
  accountId: string
  kind?: 'COLLECTION_STATUS' | 'EPISODE_WATCHED'
  animeId: string
  episodeId?: string | null
  status?: 'WATCHING' | 'WISH' | 'DONE' | null
  state?: 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED' | 'CANCELLED'
  attempts?: number
  nextAttemptAt?: Date
  lastError?: string | null
}) {
  return prisma.bangumiSyncOutbox.create({
    data: {
      accountId: data.accountId,
      kind: data.kind ?? 'COLLECTION_STATUS',
      animeId: data.animeId,
      episodeId: data.episodeId ?? null,
      status: data.status === undefined ? 'WATCHING' : data.status,
      state: data.state ?? 'PENDING',
      attempts: data.attempts ?? 0,
      nextAttemptAt: data.nextAttemptAt ?? NOW,
      lastError: data.lastError ?? null,
    },
  })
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

describe('Bangumi sync worker integration', () => {
  it('processes collection and episode events in seq order with minimal payloads and sync state', async () => {
    const { account } = await seedAccount({ lastError: 'old error' })
    const { anime, episode } = await seedMappings()
    await prisma.libraryEntry.create({
      data: { userId: account.userId, animeId: anime.id, status: 'WATCHING' },
    })
    const collection = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      status: 'WATCHING',
    })
    const watched = await createOutbox({
      accountId: account.id,
      kind: 'EPISODE_WATCHED',
      animeId: anime.id,
      episodeId: episode.id,
      status: null,
    })
    const { service, client, jobs } = createSyncHarness()

    await service.processOutbox(watched.seq, NOW)
    expect(client.upsertCollection).not.toHaveBeenCalled()
    expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: watched.seq } }),
    ).resolves.toMatchObject({ state: 'PENDING' })

    await service.processOutbox(collection.seq, NOW)
    expect(client.upsertCollection).toHaveBeenCalledWith({
      subjectId: 400602,
      type: 3,
      accessToken: 'access-token',
    })
    expect(jobs.enqueueBangumiSync).toHaveBeenCalledWith(watched.seq)
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: collection.seq } }),
    ).resolves.toMatchObject({ state: 'DONE', lastError: null, attempts: 0 })
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({ lastSyncAt: NOW, lastError: null, status: 'ACTIVE' })

    await service.processOutbox(watched.seq, NOW)
    expect(client.upsertCollection.mock.invocationCallOrder[1]).toBeLessThan(
      client.markEpisodeWatched.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    )
    expect(client.upsertCollection).toHaveBeenLastCalledWith({
      subjectId: 400602,
      type: 3,
      accessToken: 'access-token',
    })
    expect(client.markEpisodeWatched).toHaveBeenCalledWith({
      subjectId: 400602,
      episodeId: 5001,
      accessToken: 'access-token',
    })
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: watched.seq } }),
    ).resolves.toMatchObject({ state: 'DONE', lastError: null })
  })

  it('rotates refresh tokens, retains omitted refresh tokens, and persists new expiry', async () => {
    const { account } = await seedAccount({
      accessTokenCiphertext: encrypt('old-access'),
      refreshTokenCiphertext: encrypt('old-refresh'),
      tokenExpiresAt: new Date(NOW.getTime() + 30_000),
    })
    const { anime } = await seedMappings()
    const first = await createOutbox({ accountId: account.id, animeId: anime.id })
    const { service, client } = createSyncHarness()
    client.refreshAccessToken.mockResolvedValueOnce({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresInSec: 7200,
    })

    await service.processOutbox(first.seq, NOW)

    expect(client.refreshAccessToken).toHaveBeenCalledWith({
      refreshToken: 'old-refresh',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      tokenUrl: 'https://bgm.test/oauth/access_token',
    })
    expect(client.upsertCollection).toHaveBeenCalledWith({
      subjectId: 400602,
      type: 3,
      accessToken: 'new-access',
    })
    const rotated = await prisma.bangumiAccount.findUniqueOrThrow({
      where: { id: account.id },
    })
    expect(decrypt(rotated.accessTokenCiphertext)).toBe('new-access')
    expect(decrypt(rotated.refreshTokenCiphertext)).toBe('new-refresh')
    expect(rotated.tokenExpiresAt).toEqual(new Date(NOW.getTime() + 7_200_000))

    await prisma.bangumiAccount.update({
      where: { id: account.id },
      data: { tokenExpiresAt: new Date(NOW.getTime() + 30_000) },
    })
    const second = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      status: 'WISH',
    })
    client.refreshAccessToken.mockResolvedValueOnce({ accessToken: 'third-access' })

    await service.processOutbox(second.seq, NOW)

    const retained = await prisma.bangumiAccount.findUniqueOrThrow({
      where: { id: account.id },
    })
    expect(decrypt(retained.accessTokenCiphertext)).toBe('third-access')
    expect(decrypt(retained.refreshTokenCiphertext)).toBe('new-refresh')
    expect(retained.tokenExpiresAt).toBeNull()
    expect(client.upsertCollection).toHaveBeenLastCalledWith({
      subjectId: 400602,
      type: 1,
      accessToken: 'third-access',
    })
  })

  it('marks NEEDS_REAUTH on decrypt failure, pauses pending rows, and excludes paused accounts from sweeps', async () => {
    const { account } = await seedAccount({ accessTokenCiphertext: 'v1:broken' })
    const { anime } = await seedMappings()
    const first = await createOutbox({ accountId: account.id, animeId: anime.id })
    const second = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      status: 'DONE',
    })
    const { service, client, jobs } = createSyncHarness()

    await service.processOutbox(first.seq, NOW)

    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: first.seq } }),
    ).resolves.toMatchObject({
      state: 'FAILED',
      attempts: 1,
      lastError: ACCESS_TOKEN_DECRYPT_REASON,
    })
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: second.seq } }),
    ).resolves.toMatchObject({ state: 'PENDING' })
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({
      status: 'NEEDS_REAUTH',
      lastError: ACCESS_TOKEN_DECRYPT_REASON,
    })
    await expect(service.sweep(NOW)).resolves.toEqual({ recovered: 0, requeued: 0 })
    expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    expect(client.upsertCollection).not.toHaveBeenCalled()

    await prisma.bangumiAccount.update({
      where: { id: account.id },
      data: {
        status: 'ACTIVE',
        accessTokenCiphertext: encrypt('valid-access'),
        tokenExpiresAt: new Date(NOW.getTime() + 3_600_000),
      },
    })
    await service.processOutbox(second.seq, NOW)
    expect(client.upsertCollection).toHaveBeenCalledWith({
      subjectId: 400602,
      type: 2,
      accessToken: 'valid-access',
    })
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: second.seq } }),
    ).resolves.toMatchObject({ state: 'DONE' })
  })

  it('persists transient backoff and clears account error only after success', async () => {
    const { account } = await seedAccount({ lastError: 'previous error' })
    const { anime } = await seedMappings()
    const row = await createOutbox({ accountId: account.id, animeId: anime.id })
    const { service, client } = createSyncHarness()
    client.upsertCollection.mockRejectedValueOnce(new BangumiHttpError(503, 'down'))

    await service.processOutbox(row.seq, NOW)

    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: row.seq } }),
    ).resolves.toMatchObject({
      state: 'PENDING',
      attempts: 1,
      nextAttemptAt: new Date(NOW.getTime() + 60_000),
      lastError: 'down',
    })
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({ lastError: 'previous error', lastSyncAt: null })

    const retryNow = new Date(NOW.getTime() + 60_000)
    await service.processOutbox(row.seq, retryNow)

    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: row.seq } }),
    ).resolves.toMatchObject({ state: 'DONE', lastError: null, attempts: 1 })
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({ lastError: null, lastSyncAt: retryNow })
  })

  it('fails permanently with a visible reason when subject mapping is missing', async () => {
    const { account } = await seedAccount()
    const anime = await createAnime(prisma, { bangumiId: null })
    const row = await createOutbox({ accountId: account.id, animeId: anime.id })
    const { service, client } = createSyncHarness()

    await service.processOutbox(row.seq, NOW)

    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: row.seq } }),
    ).resolves.toMatchObject({
      state: 'FAILED',
      attempts: 1,
      lastError: MISSING_SUBJECT_MAPPING_REASON,
    })
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({
      status: 'ACTIVE',
      lastError: MISSING_SUBJECT_MAPPING_REASON,
    })
    expect(client.upsertCollection).not.toHaveBeenCalled()
  })

  it('cancels an episode event without remote writes when the local entry is gone', async () => {
    const { account } = await seedAccount()
    const { anime, episode } = await seedMappings()
    const row = await createOutbox({
      accountId: account.id,
      kind: 'EPISODE_WATCHED',
      animeId: anime.id,
      episodeId: episode.id,
      status: null,
    })
    const { service, client } = createSyncHarness()

    await service.processOutbox(row.seq, NOW)

    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: row.seq } }),
    ).resolves.toMatchObject({ state: 'CANCELLED', lastError: null, attempts: 0 })
    expect(client.upsertCollection).not.toHaveBeenCalled()
    expect(client.markEpisodeWatched).not.toHaveBeenCalled()
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({ lastSyncAt: null, lastError: null })
  })

  it('recovers stale leases with backoff or terminal failure in one sweep', async () => {
    const { account } = await seedAccount()
    const { anime } = await seedMappings()
    const staleBefore = new Date(NOW.getTime() - 11 * 60_000)
    const recoverable = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      state: 'PROCESSING',
    })
    const exhausted = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      state: 'PROCESSING',
      attempts: 4,
    })
    await prisma.bangumiSyncOutbox.updateMany({
      where: { seq: { in: [recoverable.seq, exhausted.seq] } },
      data: { updatedAt: staleBefore },
    })
    const { service, jobs } = createSyncHarness()

    await expect(service.sweep(NOW)).resolves.toEqual({ recovered: 2, requeued: 0 })

    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: recoverable.seq } }),
    ).resolves.toMatchObject({
      state: 'PENDING',
      attempts: 1,
      nextAttemptAt: new Date(NOW.getTime() + 60_000),
      lastError: STALE_PROCESSING_RETRY_REASON,
    })
    await expect(
      prisma.bangumiSyncOutbox.findUniqueOrThrow({ where: { seq: exhausted.seq } }),
    ).resolves.toMatchObject({
      state: 'FAILED',
      attempts: 5,
      lastError: STALE_PROCESSING_MAX_REASON,
    })
    await expect(
      prisma.bangumiAccount.findUniqueOrThrow({ where: { id: account.id } }),
    ).resolves.toMatchObject({
      status: 'ACTIVE',
      lastError: STALE_PROCESSING_MAX_REASON,
    })
    expect(jobs.enqueueBangumiSync).not.toHaveBeenCalled()
  })

  it('sweeps due PENDING rows in seq order, skips future rows and paused accounts, and logs enqueue failures', async () => {
    const { account } = await seedAccount()
    const other = await seedAccount({
      bangumiUserId: 7002,
      status: 'NEEDS_REAUTH',
    })
    const { anime } = await seedMappings()
    const first = await createOutbox({ accountId: account.id, animeId: anime.id })
    const second = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      status: 'DONE',
    })
    const future = await createOutbox({
      accountId: account.id,
      animeId: anime.id,
      status: 'WISH',
      nextAttemptAt: new Date(NOW.getTime() + 1),
    })
    const paused = await createOutbox({ accountId: other.account.id, animeId: anime.id })
    const { service, jobs } = createSyncHarness()
    jobs.enqueueBangumiSync
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValueOnce(undefined)

    await expect(service.sweep(NOW)).resolves.toEqual({ recovered: 0, requeued: 1 })
    expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[first.seq], [second.seq]])
    expect(jobs.enqueueBangumiSync).not.toHaveBeenCalledWith(future.seq)
    expect(jobs.enqueueBangumiSync).not.toHaveBeenCalledWith(paused.seq)
  })

  it('lets LibraryService enqueue committed seqs non-blockingly and cancels pending rows on remove', async () => {
    const { user, account } = await seedAccount()
    const { anime, episode } = await seedMappings()
    await prisma.libraryEntry.create({
      data: { userId: user.id, animeId: anime.id, status: 'WISH' },
    })
    const jobs = fakeJobs()
    const library = new LibraryService(prisma, jobs as unknown as JobsPort)

    await library.updateProgress(user.id, episode.id, {
      positionSec: 1440,
      durationSec: 1440,
      completed: true,
      clientUpdatedAt: new Date('2027-01-02T00:00:00Z'),
    })

    const rows = await prisma.bangumiSyncOutbox.findMany({
      where: { accountId: account.id },
      orderBy: { seq: 'asc' },
      select: { seq: true, kind: true, state: true },
    })
    expect(rows).toMatchObject([
      { kind: 'COLLECTION_STATUS', state: 'PENDING' },
      { kind: 'EPISODE_WATCHED', state: 'PENDING' },
    ])
    expect(jobs.enqueueBangumiSync.mock.calls).toEqual([[rows[0]?.seq], [rows[1]?.seq]])

    jobs.enqueueBangumiSync.mockRejectedValueOnce(new Error('redis down'))
    await expect(library.setStatus(user.id, anime.id, 'DONE')).resolves.toMatchObject({
      status: 'DONE',
    })
    await expect(
      prisma.bangumiSyncOutbox.count({ where: { accountId: account.id, state: 'PENDING' } }),
    ).resolves.toBe(3)

    const callsBeforeRemove = jobs.enqueueBangumiSync.mock.calls.length
    await expect(library.remove(user.id, anime.id)).resolves.toEqual({ deleted: true })
    await expect(
      prisma.bangumiSyncOutbox.findMany({
        where: { accountId: account.id },
        orderBy: { seq: 'asc' },
        select: { state: true },
      }),
    ).resolves.toEqual([{ state: 'CANCELLED' }, { state: 'CANCELLED' }, { state: 'CANCELLED' }])
    expect(jobs.enqueueBangumiSync).toHaveBeenCalledTimes(callsBeforeRemove)
  })
})
