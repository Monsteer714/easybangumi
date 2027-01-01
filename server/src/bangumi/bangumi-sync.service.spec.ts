import { Logger } from '@nestjs/common'
import {
  BangumiAccountStatus,
  BangumiOutboxKind,
  BangumiOutboxState,
  LibraryStatus,
} from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobsPort } from '../jobs/contracts'
import type { PrismaService } from '../prisma/prisma.service'
import {
  ACCESS_TOKEN_DECRYPT_REASON,
  BANGUMI_BACKOFF_BASE_MS,
  BANGUMI_SWEEP_BATCH_LIMIT,
  MALFORMED_EVENT_REASON,
  MISSING_EPISODE_MAPPING_REASON,
  MISSING_REFRESH_TOKEN_REASON,
  MISSING_SUBJECT_MAPPING_REASON,
  REFRESH_TOKEN_DECRYPT_REASON,
  REFRESHED_TOKEN_REJECTED_REASON,
  STALE_PROCESSING_MAX_REASON,
  STALE_PROCESSING_RETRY_REASON,
  BangumiSyncService,
  bangumiBackoffMs,
  collectionTypeForStatus,
} from './bangumi-sync.service'
import {
  BangumiClient,
  BangumiError,
  BangumiHttpError,
  BangumiNotFoundError,
  BangumiRateLimitError,
  type BangumiEpisodeWatchedInput,
  type BangumiRefreshTokenInput,
  type BangumiTokenResponse,
  type BangumiUpsertCollectionInput,
} from './bangumi.client'
import type { BangumiOAuthConfig } from './bangumi.config'
import { decryptBangumiToken, encryptBangumiToken } from './token-crypto'

const BASE_NOW = new Date('2027-01-01T12:00:00.000Z')
const ENCRYPTION_KEY = Buffer.alloc(32, 7)

interface AccountRecord {
  id: string
  userId: string
  bangumiUserId: number
  username: string
  accessTokenCiphertext: string
  refreshTokenCiphertext: string | null
  tokenExpiresAt: Date | null
  status: BangumiAccountStatus
  lastSyncAt: Date | null
  lastError: string | null
}

interface OutboxRecord {
  seq: number
  accountId: string
  kind: BangumiOutboxKind
  animeId: string
  episodeId: string | null
  status: LibraryStatus | null
  state: BangumiOutboxState
  attempts: number
  nextAttemptAt: Date
  lastError: string | null
  updatedAt: Date
}

interface AnimeRecord {
  id: string
  bangumiId: number | null
}

interface EpisodeRecord {
  id: string
  animeId: string
  bangumiEpisodeId: number | null
}

interface OutboxWhere {
  accountId?: string
  seq?: number | { lt: number }
  state?: BangumiOutboxState | { in: BangumiOutboxState[] }
  nextAttemptAt?: { lte: Date }
  updatedAt?: { lt: Date }
  account?: { status: BangumiAccountStatus }
}

interface OutboxUpdateData {
  state?: BangumiOutboxState
  attempts?: number
  nextAttemptAt?: Date
  lastError?: string | null
  updatedAt?: Date
}

interface AccountWhere {
  id?: string
  status?: BangumiAccountStatus
  accessTokenCiphertext?: string
  refreshTokenCiphertext?: string | null
}

interface AccountUpdateData {
  accessTokenCiphertext?: string
  refreshTokenCiphertext?: string | null
  tokenExpiresAt?: Date | null
  status?: BangumiAccountStatus
  lastSyncAt?: Date | null
  lastError?: string | null
}

interface FakePrisma {
  bangumiAccount: {
    findUnique(args: { where: { id?: string; userId?: string } }): Promise<AccountRecord | null>
    updateMany(args: { where: AccountWhere; data: AccountUpdateData }): Promise<{ count: number }>
  }
  bangumiSyncOutbox: {
    findUnique(args: { where: { seq: number } }): Promise<OutboxRecord | null>
    findFirst(args: { where?: OutboxWhere; orderBy?: { seq: 'asc' } }): Promise<OutboxRecord | null>
    findMany(args: {
      where?: OutboxWhere
      orderBy?: { seq: 'asc' }
      take?: number
    }): Promise<OutboxRecord[]>
    count(args: { where?: OutboxWhere }): Promise<number>
    updateMany(args: { where: OutboxWhere; data: OutboxUpdateData }): Promise<{ count: number }>
  }
  anime: {
    findUnique(args: { where: { id: string } }): Promise<AnimeRecord | null>
  }
  episode: {
    findUnique(args: {
      where: { id: string }
    }): Promise<(EpisodeRecord & { anime: { bangumiId: number | null } }) | null>
  }
  libraryEntry: {
    findUnique(args: {
      where: { userId_animeId: { userId: string; animeId: string } }
    }): Promise<{ status: LibraryStatus } | null>
  }
  $transaction<T>(callback: (tx: FakePrisma) => Promise<T>): Promise<T>
}

function encrypt(value: string): string {
  return encryptBangumiToken(value, ENCRYPTION_KEY)
}

function decrypt(value: string | null): string {
  if (value === null) throw new Error('ciphertext is null')
  return decryptBangumiToken(value, ENCRYPTION_KEY)
}

function matchesState(
  filter: BangumiOutboxState | { in: BangumiOutboxState[] },
  state: BangumiOutboxState,
): boolean {
  if (typeof filter === 'string') return state === filter
  return filter.in.includes(state)
}

function createFakeStore(now: Date) {
  const accounts = new Map<string, AccountRecord>()
  const outboxes = new Map<number, OutboxRecord>()
  const anime = new Map<string, AnimeRecord>()
  const episodes = new Map<string, EpisodeRecord>()
  const entries = new Map<string, LibraryStatus>()
  let nextSeq = 1

  const entryKey = (userId: string, animeId: string): string => `${userId}:${animeId}`

  const matchesOutboxWhere = (row: OutboxRecord, where: OutboxWhere = {}): boolean => {
    if (where.accountId !== undefined && row.accountId !== where.accountId) return false
    if (where.seq !== undefined) {
      if (typeof where.seq === 'number') {
        if (row.seq !== where.seq) return false
      } else if (!(row.seq < where.seq.lt)) {
        return false
      }
    }
    if (where.state !== undefined && !matchesState(where.state, row.state)) return false
    if (
      where.nextAttemptAt !== undefined &&
      !(row.nextAttemptAt.getTime() <= where.nextAttemptAt.lte.getTime())
    ) {
      return false
    }
    if (
      where.updatedAt !== undefined &&
      !(row.updatedAt.getTime() < where.updatedAt.lt.getTime())
    ) {
      return false
    }
    if (where.account !== undefined) {
      const account = accounts.get(row.accountId)
      if (!account || account.status !== where.account.status) return false
    }
    return true
  }

  const sortedOutboxes = (where: OutboxWhere = {}, take?: number): Array<OutboxRecord> => {
    const rows = [...outboxes.values()]
      .filter((row) => matchesOutboxWhere(row, where))
      .sort((left, right) => left.seq - right.seq)
      .map((row) => ({ ...row }))
    return take === undefined ? rows : rows.slice(0, take)
  }

  const matchesAccountWhere = (account: AccountRecord, where: AccountWhere): boolean => {
    if (where.id !== undefined && account.id !== where.id) return false
    if (where.status !== undefined && account.status !== where.status) return false
    if (
      where.accessTokenCiphertext !== undefined &&
      account.accessTokenCiphertext !== where.accessTokenCiphertext
    ) {
      return false
    }
    if (
      'refreshTokenCiphertext' in where &&
      account.refreshTokenCiphertext !== where.refreshTokenCiphertext
    ) {
      return false
    }
    return true
  }

  const prisma: FakePrisma = {
    bangumiAccount: {
      async findUnique(args: { where: { id?: string; userId?: string } }) {
        const account =
          args.where.id !== undefined
            ? accounts.get(args.where.id)
            : [...accounts.values()].find((row) => row.userId === args.where.userId)
        return account ? { ...account } : null
      },
      async updateMany(args: { where: AccountWhere; data: AccountUpdateData }) {
        let count = 0
        for (const account of accounts.values()) {
          if (!matchesAccountWhere(account, args.where)) continue
          Object.assign(account, args.data)
          count += 1
        }
        return { count }
      },
    },
    bangumiSyncOutbox: {
      async findUnique(args: { where: { seq: number } }) {
        const row = outboxes.get(args.where.seq)
        return row ? { ...row } : null
      },
      async findFirst(args: { where?: OutboxWhere; orderBy?: { seq: 'asc' } }) {
        const [row] = sortedOutboxes(args.where, 1)
        return row ?? null
      },
      async findMany(args: { where?: OutboxWhere; orderBy?: { seq: 'asc' }; take?: number }) {
        return sortedOutboxes(args.where, args.take)
      },
      async count(args: { where?: OutboxWhere }) {
        return [...outboxes.values()].filter((row) => matchesOutboxWhere(row, args.where)).length
      },
      async updateMany(args: { where: OutboxWhere; data: OutboxUpdateData }) {
        let count = 0
        for (const row of outboxes.values()) {
          if (!matchesOutboxWhere(row, args.where)) continue
          Object.assign(row, args.data)
          count += 1
        }
        return { count }
      },
    },
    anime: {
      async findUnique(args: { where: { id: string } }) {
        const row = anime.get(args.where.id)
        return row ? { ...row } : null
      },
    },
    episode: {
      async findUnique(args: { where: { id: string } }) {
        const episode = episodes.get(args.where.id)
        if (!episode) return null
        const parent = anime.get(episode.animeId)
        return {
          ...episode,
          anime: { bangumiId: parent?.bangumiId ?? null },
        }
      },
    },
    libraryEntry: {
      async findUnique(args: { where: { userId_animeId: { userId: string; animeId: string } } }) {
        const { userId, animeId } = args.where.userId_animeId
        const status = entries.get(entryKey(userId, animeId))
        return status === undefined ? null : { status }
      },
    },
    $transaction: async <T>(callback: (tx: FakePrisma) => Promise<T>): Promise<T> =>
      callback(prisma),
  }

  return {
    prisma,
    now,
    seedAccount(overrides: Partial<AccountRecord> = {}): AccountRecord {
      const record: AccountRecord = {
        id: 'acct-1',
        userId: 'u1',
        bangumiUserId: 1001,
        username: 'alice',
        accessTokenCiphertext: encrypt('access-token'),
        refreshTokenCiphertext: encrypt('refresh-token'),
        tokenExpiresAt: new Date(now.getTime() + 3_600_000),
        status: BangumiAccountStatus.ACTIVE,
        lastSyncAt: null,
        lastError: null,
        ...overrides,
      }
      accounts.set(record.id, record)
      return record
    },
    getAccount(id = 'acct-1'): AccountRecord {
      const account = accounts.get(id)
      if (!account) throw new Error(`missing account ${id}`)
      return account
    },
    seedOutbox(overrides: Partial<OutboxRecord> & { seq?: number } = {}): OutboxRecord {
      const seq = overrides.seq ?? nextSeq
      if (seq >= nextSeq) nextSeq = seq + 1
      const record: OutboxRecord = {
        seq,
        accountId: 'acct-1',
        kind: BangumiOutboxKind.COLLECTION_STATUS,
        animeId: 'a1',
        episodeId: null,
        status: LibraryStatus.WATCHING,
        state: BangumiOutboxState.PENDING,
        attempts: 0,
        nextAttemptAt: new Date(now.getTime()),
        lastError: null,
        updatedAt: new Date(now.getTime()),
        ...overrides,
      }
      outboxes.set(seq, record)
      return record
    },
    getOutbox(seq: number): OutboxRecord {
      const row = outboxes.get(seq)
      if (!row) throw new Error(`missing outbox ${seq}`)
      return row
    },
    seedAnime(id = 'a1', bangumiId: number | null = 500): AnimeRecord {
      const record = { id, bangumiId }
      anime.set(id, record)
      return record
    },
    seedEpisode(id = 'ep1', animeId = 'a1', bangumiEpisodeId: number | null = 700): EpisodeRecord {
      const record = { id, animeId, bangumiEpisodeId }
      episodes.set(id, record)
      return record
    },
    seedEntry(userId = 'u1', animeId = 'a1', status: LibraryStatus = LibraryStatus.WATCHING): void {
      entries.set(entryKey(userId, animeId), status)
    },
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
        accessToken: 'refreshed-access',
      }),
    ),
  }
}

function createJobs() {
  return {
    enqueueBangumiSync: vi.fn(async (_outboxId: number): Promise<void> => undefined),
  }
}

function enabledConfig(): Extract<BangumiOAuthConfig, { enabled: true }> {
  return {
    enabled: true,
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'http://127.0.0.1:8080/api/auth/bangumi/callback',
    authorizeUrl: 'https://bgm.test/oauth/authorize',
    tokenUrl: 'https://bgm.test/oauth/access_token',
    apiBaseUrl: 'https://api.bgm.test',
    tokenEncryptionKey: ENCRYPTION_KEY,
  }
}

function createHarness(config: BangumiOAuthConfig = enabledConfig()) {
  const store = createFakeStore(BASE_NOW)
  const client = createClient()
  const jobs = createJobs()
  const service = new BangumiSyncService(
    store.prisma as unknown as PrismaService,
    config,
    client as unknown as BangumiClient,
    jobs as unknown as JobsPort,
  )
  return { store, prisma: store.prisma, client, jobs, service, config }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('Bangumi sync helpers', () => {
  it('maps library statuses to Bangumi collection types', () => {
    expect(collectionTypeForStatus(LibraryStatus.WATCHING)).toBe(3)
    expect(collectionTypeForStatus(LibraryStatus.WISH)).toBe(1)
    expect(collectionTypeForStatus(LibraryStatus.DONE)).toBe(2)
    expect(() => collectionTypeForStatus('BOGUS' as LibraryStatus)).toThrow(
      'Unsupported Bangumi library status',
    )
  })

  it('uses the frozen exponential backoff schedule and respects retryAfterMs', () => {
    expect(BANGUMI_BACKOFF_BASE_MS).toBe(60_000)
    expect(bangumiBackoffMs(1)).toBe(60_000)
    expect(bangumiBackoffMs(2)).toBe(120_000)
    expect(bangumiBackoffMs(3)).toBe(240_000)
    expect(bangumiBackoffMs(4)).toBe(480_000)
    expect(bangumiBackoffMs(1, 120_000)).toBe(120_000)
    expect(bangumiBackoffMs(2, 1_000)).toBe(120_000)
    expect(bangumiBackoffMs(1, Number.NaN)).toBe(60_000)
  })
})

describe('BangumiSyncService', () => {
  let h: ReturnType<typeof createHarness>

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    h = createHarness()
  })

  function seedLinkedMappings() {
    h.store.seedAccount()
    h.store.seedAnime('a1', 500)
    h.store.seedEpisode('ep1', 'a1', 700)
  }

  describe('processing guards and ordering', () => {
    it('skips all delivery when OAuth configuration is disabled', async () => {
      const disabled = createHarness({ enabled: false })
      disabled.store.seedAccount()
      disabled.store.seedAnime('a1', 500)
      const row = disabled.store.seedOutbox()

      await disabled.service.processOutbox(row.seq, BASE_NOW)
      await expect(disabled.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 0,
        requeued: 0,
      })

      expect(disabled.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 0,
      })
      expect(disabled.client.upsertCollection).not.toHaveBeenCalled()
      expect(disabled.jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('ignores missing, non-pending, future, and account-paused rows', async () => {
      seedLinkedMappings()
      await expect(h.service.processOutbox(999, BASE_NOW)).resolves.toBeUndefined()

      for (const state of [
        BangumiOutboxState.DONE,
        BangumiOutboxState.FAILED,
        BangumiOutboxState.CANCELLED,
        BangumiOutboxState.PROCESSING,
      ]) {
        const row = h.store.seedOutbox({ state })
        await h.service.processOutbox(row.seq, BASE_NOW)
        expect(h.store.getOutbox(row.seq).state).toBe(state)
      }

      const future = h.store.seedOutbox({
        nextAttemptAt: new Date(BASE_NOW.getTime() + 1),
      })
      await h.service.processOutbox(future.seq, BASE_NOW)
      expect(h.store.getOutbox(future.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()

      const paused = h.store.seedOutbox()
      h.store.getAccount().status = BangumiAccountStatus.NEEDS_REAUTH
      await h.service.processOutbox(paused.seq, BASE_NOW)
      expect(h.store.getOutbox(paused.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()

      const orphan = h.store.seedOutbox({ accountId: 'missing-account' })
      await h.service.processOutbox(orphan.seq, BASE_NOW)
      expect(h.store.getOutbox(orphan.seq).state).toBe(BangumiOutboxState.PENDING)
    })

    it('returns without processing when the conditional claim loses', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      const originalUpdateMany = h.prisma.bangumiSyncOutbox.updateMany
      h.prisma.bangumiSyncOutbox.updateMany = async (args) => {
        if (args.data.state === BangumiOutboxState.PROCESSING) return { count: 0 }
        return originalUpdateMany(args)
      }

      await h.service.processOutbox(row.seq, BASE_NOW)
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('resets a claimed row to PENDING without consuming an attempt when paused mid-claim', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      const originalUpdateMany = h.prisma.bangumiSyncOutbox.updateMany
      let claimed = false
      h.prisma.bangumiSyncOutbox.updateMany = async (args) => {
        const result = await originalUpdateMany(args)
        if (!claimed && args.data.state === BangumiOutboxState.PROCESSING) {
          claimed = true
          h.store.getAccount().status = BangumiAccountStatus.NEEDS_REAUTH
        }
        return result
      }

      await h.service.processOutbox(row.seq, BASE_NOW)
      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 0,
        lastError: null,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('processes rows strictly in seq order per account and advances to the next pending row', async () => {
      seedLinkedMappings()
      h.store.getAccount().lastError = 'previous error'
      const first = h.store.seedOutbox()
      const second = h.store.seedOutbox({ status: LibraryStatus.DONE })

      await h.service.processOutbox(second.seq, BASE_NOW)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
      expect(h.store.getOutbox(second.seq).state).toBe(BangumiOutboxState.PENDING)

      await h.service.processOutbox(first.seq, BASE_NOW)
      expect(h.client.upsertCollection).toHaveBeenCalledTimes(1)
      expect(h.client.upsertCollection).toHaveBeenCalledWith({
        subjectId: 500,
        type: 3,
        accessToken: 'access-token',
      })
      expect(h.store.getOutbox(first.seq).state).toBe(BangumiOutboxState.DONE)
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[second.seq]])
      expect(h.store.getAccount()).toMatchObject({
        lastSyncAt: BASE_NOW,
        lastError: null,
      })

      await h.service.processOutbox(second.seq, BASE_NOW)
      expect(h.store.getOutbox(second.seq).state).toBe(BangumiOutboxState.DONE)
      expect(h.client.upsertCollection).toHaveBeenLastCalledWith({
        subjectId: 500,
        type: 2,
        accessToken: 'access-token',
      })
    })

    it('does not let terminal rows or another account block later events', async () => {
      seedLinkedMappings()
      h.store.seedOutbox({ seq: 1, state: BangumiOutboxState.DONE })
      h.store.seedOutbox({ seq: 2, state: BangumiOutboxState.FAILED })
      h.store.seedOutbox({ seq: 3, state: BangumiOutboxState.CANCELLED })
      h.store.seedAccount({ id: 'acct-2', userId: 'u2', bangumiUserId: 1002, username: 'bob' })
      h.store.seedOutbox({ seq: 4, accountId: 'acct-2' })
      const target = h.store.seedOutbox({ seq: 5 })

      await h.service.processOutbox(target.seq, BASE_NOW)
      expect(h.store.getOutbox(target.seq).state).toBe(BangumiOutboxState.DONE)
      expect(h.client.upsertCollection).toHaveBeenCalledTimes(1)
    })

    it('only enqueues the next pending row when it is already due', async () => {
      seedLinkedMappings()
      const first = h.store.seedOutbox()
      const future = h.store.seedOutbox({
        nextAttemptAt: new Date(BASE_NOW.getTime() + 60_000),
      })

      await h.service.processOutbox(first.seq, BASE_NOW)
      expect(h.store.getOutbox(future.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('marks unknown event kinds as malformed permanent failures and continues', async () => {
      seedLinkedMappings()
      const bad = h.store.seedOutbox({
        kind: 'UNKNOWN' as BangumiOutboxKind,
      })
      const next = h.store.seedOutbox()

      await h.service.processOutbox(bad.seq, BASE_NOW)
      expect(h.store.getOutbox(bad.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: MALFORMED_EVENT_REASON,
      })
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: MALFORMED_EVENT_REASON,
      })
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[next.seq]])
    })

    it('rethrows unexpected client errors and leaves the row PROCESSING for stale recovery', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      h.client.upsertCollection.mockRejectedValueOnce(new Error('unexpected bug'))

      await expect(h.service.processOutbox(row.seq, BASE_NOW)).rejects.toThrow('unexpected bug')
      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PROCESSING,
        attempts: 0,
      })
    })
  })

  describe('COLLECTION_STATUS events', () => {
    it.each([
      [LibraryStatus.WATCHING, 3],
      [LibraryStatus.WISH, 1],
      [LibraryStatus.DONE, 2],
    ])('sends only the mapped type for %s and marks DONE', async (status, type) => {
      seedLinkedMappings()
      const row = h.store.seedOutbox({ status })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.upsertCollection).toHaveBeenCalledWith({
        subjectId: 500,
        type,
        accessToken: 'access-token',
      })
      expect(h.client.markEpisodeWatched).not.toHaveBeenCalled()
      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.DONE,
        lastError: null,
        attempts: 0,
      })
      expect(h.store.getAccount()).toMatchObject({
        lastSyncAt: BASE_NOW,
        lastError: null,
        status: BangumiAccountStatus.ACTIVE,
      })
    })

    it.each([
      ['missing anime row', null],
      ['null subject id', 0],
    ])('fails permanently for %s', async (_label, bangumiId) => {
      h.store.seedAccount()
      if (bangumiId !== null) {
        h.store.seedAnime('a1', null)
      }
      const row = h.store.seedOutbox()
      const next = h.store.seedOutbox()

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: MISSING_SUBJECT_MAPPING_REASON,
      })
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: MISSING_SUBJECT_MAPPING_REASON,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[next.seq]])
    })

    it('fails permanently for missing or invalid status payloads', async () => {
      seedLinkedMappings()
      const missing = h.store.seedOutbox({ status: null })
      await h.service.processOutbox(missing.seq, BASE_NOW)
      expect(h.store.getOutbox(missing.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        lastError: MALFORMED_EVENT_REASON,
      })

      const invalid = h.store.seedOutbox({ status: 'BOGUS' as LibraryStatus })
      h.jobs.enqueueBangumiSync.mockClear()
      await h.service.processOutbox(invalid.seq, BASE_NOW)
      expect(h.store.getOutbox(invalid.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        lastError: MALFORMED_EVENT_REASON,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('truncates long failure reasons to 500 characters on row and account', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      h.client.upsertCollection.mockRejectedValueOnce(
        new BangumiHttpError(422, `${'very long failure '.repeat(60)}secret-token-value`),
      )

      await h.service.processOutbox(row.seq, BASE_NOW)

      const stored = h.store.getOutbox(row.seq)
      expect(stored.state).toBe(BangumiOutboxState.FAILED)
      expect(stored.lastError).toHaveLength(500)
      expect(stored.lastError?.startsWith('very long failure')).toBe(true)
      expect(stored.lastError).not.toContain('secret-token-value')
      expect(h.store.getAccount().lastError).toBe(stored.lastError)
    })
  })

  describe('EPISODE_WATCHED events', () => {
    it.each([
      [LibraryStatus.WATCHING, 3],
      [LibraryStatus.WISH, 1],
      [LibraryStatus.DONE, 2],
    ])(
      'ensures the current local collection (%s) then patches only the mapped episode',
      async (entryStatus, collectionType) => {
        seedLinkedMappings()
        h.store.seedEntry('u1', 'a1', entryStatus)
        const row = h.store.seedOutbox({
          kind: BangumiOutboxKind.EPISODE_WATCHED,
          episodeId: 'ep1',
          status: null,
        })

        await h.service.processOutbox(row.seq, BASE_NOW)

        expect(h.client.upsertCollection).toHaveBeenCalledWith({
          subjectId: 500,
          type: collectionType,
          accessToken: 'access-token',
        })
        expect(h.client.markEpisodeWatched).toHaveBeenCalledWith({
          subjectId: 500,
          episodeId: 700,
          accessToken: 'access-token',
        })
        expect(h.client.upsertCollection.mock.invocationCallOrder[0]).toBeLessThan(
          h.client.markEpisodeWatched.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
        )
        expect(h.store.getOutbox(row.seq)).toMatchObject({
          state: BangumiOutboxState.DONE,
          lastError: null,
        })
        expect(h.store.getAccount().lastSyncAt).toEqual(BASE_NOW)
      },
    )

    it('cancels the event without remote writes when the local entry is gone', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox({
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        episodeId: 'ep1',
        status: null,
      })
      const next = h.store.seedOutbox()
      h.store.getAccount().lastError = 'previous error'

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.CANCELLED,
        lastError: null,
        attempts: 0,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
      expect(h.client.markEpisodeWatched).not.toHaveBeenCalled()
      expect(h.store.getAccount()).toMatchObject({
        lastSyncAt: null,
        lastError: 'previous error',
      })
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[next.seq]])
    })

    it('fails permanently before the entry check when the episode is unmapped', async () => {
      h.store.seedAccount()
      h.store.seedAnime('a1', 500)
      h.store.seedEpisode('ep1', 'a1', null)
      const row = h.store.seedOutbox({
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        episodeId: 'ep1',
        status: null,
      })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: MISSING_EPISODE_MAPPING_REASON,
      })
      expect(h.store.getAccount().lastError).toBe(MISSING_EPISODE_MAPPING_REASON)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('fails permanently when the episode subject mapping is missing', async () => {
      h.store.seedAccount()
      h.store.seedAnime('a1', null)
      h.store.seedEpisode('ep1', 'a1', 700)
      h.store.seedEntry('u1', 'a1', LibraryStatus.WATCHING)
      const row = h.store.seedOutbox({
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        episodeId: 'ep1',
        status: null,
      })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        lastError: MISSING_SUBJECT_MAPPING_REASON,
      })
    })

    it.each([
      ['missing episodeId', { episodeId: null }],
      ['missing episode row', { episodeId: 'ghost' }],
      ['episode from another anime', { episodeId: 'ep-other' }],
    ])('fails permanently for malformed event: %s', async (_label, overrides) => {
      seedLinkedMappings()
      h.store.seedAnime('a2', 501)
      h.store.seedEpisode('ep-other', 'a2', 701)
      h.store.seedEntry('u1', 'a1', LibraryStatus.WATCHING)
      const row = h.store.seedOutbox({
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        status: null,
        ...overrides,
      })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: MALFORMED_EVENT_REASON,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('does not patch when ensure-collection is permanently rejected', async () => {
      seedLinkedMappings()
      h.store.seedEntry('u1', 'a1', LibraryStatus.WATCHING)
      const row = h.store.seedOutbox({
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        episodeId: 'ep1',
        status: null,
      })
      h.client.upsertCollection.mockRejectedValueOnce(new BangumiHttpError(403, 'forbidden'))

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.markEpisodeWatched).not.toHaveBeenCalled()
      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: 'forbidden',
      })
      expect(h.store.getAccount().lastError).toBe('forbidden')
    })

    it('backs off transient patch failures and recomputes on retry', async () => {
      seedLinkedMappings()
      h.store.seedEntry('u1', 'a1', LibraryStatus.WATCHING)
      h.store.getAccount().lastError = 'previous error'
      const row = h.store.seedOutbox({
        kind: BangumiOutboxKind.EPISODE_WATCHED,
        episodeId: 'ep1',
        status: null,
      })
      h.client.markEpisodeWatched.mockRejectedValueOnce(new BangumiHttpError(503, 'down'))

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 1,
        nextAttemptAt: new Date(BASE_NOW.getTime() + 60_000),
        lastError: 'down',
      })
      expect(h.store.getAccount().lastError).toBe('previous error')
      expect(h.client.upsertCollection).toHaveBeenCalledTimes(1)

      const retryNow = new Date(BASE_NOW.getTime() + 60_000)
      await h.service.processOutbox(row.seq, retryNow)

      expect(h.client.upsertCollection).toHaveBeenCalledTimes(2)
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
      expect(h.store.getAccount()).toMatchObject({
        lastSyncAt: retryNow,
        lastError: null,
      })
    })
  })

  describe('token handling and refresh rotation', () => {
    it('marks NEEDS_REAUTH and pauses other rows when access token decryption fails', async () => {
      seedLinkedMappings()
      h.store.getAccount().accessTokenCiphertext = 'v1:broken'
      const row = h.store.seedOutbox()
      const other = h.store.seedOutbox()

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: ACCESS_TOKEN_DECRYPT_REASON,
      })
      expect(h.store.getOutbox(other.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.NEEDS_REAUTH,
        lastError: ACCESS_TOKEN_DECRYPT_REASON,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
      expect(h.jobs.enqueueBangumiSync).not.toHaveBeenCalled()

      await h.service.processOutbox(other.seq, BASE_NOW)
      expect(h.store.getOutbox(other.seq).state).toBe(BangumiOutboxState.PENDING)
      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 0,
        requeued: 0,
      })
    })

    it('proactively refreshes tokens at the 60s boundary and persists encrypted rotation atomically', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 60_000)
      account.accessTokenCiphertext = encrypt('old-access')
      account.refreshTokenCiphertext = encrypt('old-refresh')
      const oldAccessCiphertext = account.accessTokenCiphertext
      const oldRefreshCiphertext = account.refreshTokenCiphertext
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockResolvedValueOnce({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresInSec: 7200,
      })
      const originalUpdateMany = h.prisma.bangumiAccount.updateMany
      const updateCalls: Parameters<typeof originalUpdateMany>[0][] = []
      h.prisma.bangumiAccount.updateMany = async (args) => {
        updateCalls.push(args)
        return originalUpdateMany(args)
      }

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.refreshAccessToken).toHaveBeenCalledWith({
        refreshToken: 'old-refresh',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        tokenUrl: 'https://bgm.test/oauth/access_token',
      })
      expect(h.client.upsertCollection).toHaveBeenCalledWith({
        subjectId: 500,
        type: 3,
        accessToken: 'new-access',
      })
      const tokenUpdates = updateCalls.filter(
        (call) => call.data.accessTokenCiphertext !== undefined,
      )
      expect(tokenUpdates).toHaveLength(1)
      expect(tokenUpdates[0]?.where).toEqual({
        id: 'acct-1',
        status: BangumiAccountStatus.ACTIVE,
        accessTokenCiphertext: oldAccessCiphertext,
        refreshTokenCiphertext: oldRefreshCiphertext,
      })
      expect(tokenUpdates[0]?.data).toMatchObject({
        tokenExpiresAt: new Date(BASE_NOW.getTime() + 7_200_000),
      })
      const updated = h.store.getAccount()
      expect(decrypt(updated.accessTokenCiphertext)).toBe('new-access')
      expect(decrypt(updated.refreshTokenCiphertext)).toBe('new-refresh')
      expect(updated.tokenExpiresAt).toEqual(new Date(BASE_NOW.getTime() + 7_200_000))
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
    })

    it('retains the existing refresh token and clears expiry when the response omits them', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      account.refreshTokenCiphertext = encrypt('old-refresh')
      const oldRefreshCiphertext = account.refreshTokenCiphertext
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockResolvedValueOnce({ accessToken: 'new-access' })

      await h.service.processOutbox(row.seq, BASE_NOW)

      const updated = h.store.getAccount()
      expect(decrypt(updated.accessTokenCiphertext)).toBe('new-access')
      expect(updated.refreshTokenCiphertext).toBe(oldRefreshCiphertext)
      expect(decrypt(updated.refreshTokenCiphertext)).toBe('old-refresh')
      expect(updated.tokenExpiresAt).toBeNull()
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
    })

    it('does not refresh when the token expires outside the skew window', async () => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = new Date(BASE_NOW.getTime() + 60_001)
      const row = h.store.seedOutbox()

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.refreshAccessToken).not.toHaveBeenCalled()
      expect(h.client.upsertCollection).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: 'access-token' }),
      )
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
    })

    it('uses the access token with null expiry and refreshes once after a 401, retrying once', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = null
      account.accessTokenCiphertext = encrypt('old-access')
      const row = h.store.seedOutbox()
      h.client.upsertCollection
        .mockRejectedValueOnce(new BangumiHttpError(401, 'unauthorized'))
        .mockResolvedValueOnce(undefined)
      h.client.refreshAccessToken.mockResolvedValueOnce({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresInSec: 3600,
      })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.refreshAccessToken).toHaveBeenCalledTimes(1)
      expect(h.client.upsertCollection).toHaveBeenCalledTimes(2)
      expect(h.client.upsertCollection.mock.calls.map(([input]) => input.accessToken)).toEqual([
        'old-access',
        'new-access',
      ])
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
      expect(decrypt(h.store.getAccount().accessTokenCiphertext)).toBe('new-access')
      expect(decrypt(h.store.getAccount().refreshTokenCiphertext)).toBe('new-refresh')
    })

    it('marks NEEDS_REAUTH without a second refresh when a proactively refreshed token gets 401', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      const row = h.store.seedOutbox()
      const other = h.store.seedOutbox()
      h.client.refreshAccessToken.mockResolvedValueOnce({ accessToken: 'new-access' })
      h.client.upsertCollection.mockRejectedValueOnce(
        new BangumiHttpError(401, 'still unauthorized'),
      )

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.refreshAccessToken).toHaveBeenCalledTimes(1)
      expect(h.client.upsertCollection).toHaveBeenCalledTimes(1)
      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: REFRESHED_TOKEN_REJECTED_REASON,
      })
      expect(h.store.getOutbox(other.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.NEEDS_REAUTH,
        lastError: REFRESHED_TOKEN_REJECTED_REASON,
      })
      expect(h.jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('marks NEEDS_REAUTH when the retried call is still 401 after refresh', async () => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = null
      const row = h.store.seedOutbox()
      h.client.upsertCollection
        .mockRejectedValueOnce(new BangumiHttpError(401, 'unauthorized'))
        .mockRejectedValueOnce(new BangumiHttpError(401, 'unauthorized again'))
      h.client.refreshAccessToken.mockResolvedValueOnce({ accessToken: 'new-access' })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.refreshAccessToken).toHaveBeenCalledTimes(1)
      expect(h.client.upsertCollection).toHaveBeenCalledTimes(2)
      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: REFRESHED_TOKEN_REJECTED_REASON,
      })
      expect(h.store.getAccount().status).toBe(BangumiAccountStatus.NEEDS_REAUTH)
    })

    it('marks NEEDS_REAUTH when the refresh token is missing or cannot be decrypted', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      account.refreshTokenCiphertext = null
      const missing = h.store.seedOutbox()

      await h.service.processOutbox(missing.seq, BASE_NOW)
      expect(h.store.getOutbox(missing.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        lastError: MISSING_REFRESH_TOKEN_REASON,
      })
      expect(h.store.getAccount().status).toBe(BangumiAccountStatus.NEEDS_REAUTH)
      expect(h.client.refreshAccessToken).not.toHaveBeenCalled()

      account.status = BangumiAccountStatus.ACTIVE
      account.refreshTokenCiphertext = 'v1:broken'
      const corrupt = h.store.seedOutbox()
      await h.service.processOutbox(corrupt.seq, BASE_NOW)
      expect(h.store.getOutbox(corrupt.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        lastError: REFRESH_TOKEN_DECRYPT_REASON,
      })
      expect(h.store.getAccount().status).toBe(BangumiAccountStatus.NEEDS_REAUTH)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it.each([400, 401, 403])('treats refresh HTTP %s as NEEDS_REAUTH', async (status) => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockRejectedValueOnce(
        new BangumiHttpError(status, 'invalid_grant'),
      )

      await h.service.processOutbox(row.seq, BASE_NOW)

      const stored = h.store.getOutbox(row.seq)
      expect(stored.state).toBe(BangumiOutboxState.FAILED)
      expect(stored.lastError).toContain('Bangumi token refresh failed: invalid_grant')
      expect(stored.lastError?.length).toBeLessThanOrEqual(500)
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.NEEDS_REAUTH,
        lastError: stored.lastError,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('treats unexpected refresh HTTP statuses as permanent without NEEDS_REAUTH', async () => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockRejectedValueOnce(new BangumiHttpError(404, 'missing'))

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
      })
      expect(h.store.getOutbox(row.seq).lastError).toContain(
        'Bangumi token refresh failed: missing',
      )
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: h.store.getOutbox(row.seq).lastError,
      })
    })

    it.each([
      ['429 with retry-after', () => new BangumiRateLimitError('rate limited', 120_000), 120_000],
      ['500', () => new BangumiHttpError(500, 'server error'), 60_000],
      ['503', () => new BangumiHttpError(503, 'unavailable'), 60_000],
      ['timeout', () => new BangumiError('TIMEOUT', 'timed out'), 60_000],
      ['network', () => new BangumiError('NETWORK', 'network failed'), 60_000],
    ])('backs off transient refresh errors: %s', async (_label, makeError, delayMs) => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      h.store.getAccount().lastError = 'previous error'
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockRejectedValueOnce(makeError())

      await h.service.processOutbox(row.seq, BASE_NOW)

      const stored = h.store.getOutbox(row.seq)
      expect(stored).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 1,
        nextAttemptAt: new Date(BASE_NOW.getTime() + delayMs),
      })
      expect(stored.lastError).toContain('Bangumi token refresh failed:')
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: 'previous error',
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('treats invalid refreshed token material as a permanent storage failure', async () => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockResolvedValueOnce({ accessToken: '' })

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 1,
        lastError: 'Bangumi token could not be stored safely',
      })
      expect(h.store.getAccount().status).toBe(BangumiAccountStatus.ACTIVE)
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })

    it('single-flights concurrent refreshes per account', async () => {
      seedLinkedMappings()
      h.store.getAccount().tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      const pendingRefresh = deferred<BangumiTokenResponse>()
      h.client.refreshAccessToken.mockReturnValueOnce(pendingRefresh.promise)
      const internal = h.service as unknown as {
        getValidAccessToken(
          accountId: string,
          forceRefresh: boolean,
          now: Date,
        ): Promise<{ accessToken: string; refreshed: boolean } | null>
      }

      const first = internal.getValidAccessToken('acct-1', false, BASE_NOW)
      const second = internal.getValidAccessToken('acct-1', false, BASE_NOW)
      pendingRefresh.resolve({ accessToken: 'new-access', refreshToken: 'new-refresh' })
      await expect(Promise.all([first, second])).resolves.toEqual([
        { accessToken: 'new-access', refreshed: true },
        { accessToken: 'new-access', refreshed: true },
      ])
      expect(h.client.refreshAccessToken).toHaveBeenCalledTimes(1)
    })

    it('reloads the latest account tokens when a CAS conflict reveals a concurrent reauth', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      account.accessTokenCiphertext = encrypt('old-access')
      account.refreshTokenCiphertext = encrypt('old-refresh')
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockResolvedValueOnce({ accessToken: 'stale-new-access' })
      const originalUpdateMany = h.prisma.bangumiAccount.updateMany
      h.prisma.bangumiAccount.updateMany = async (_args) => {
        account.accessTokenCiphertext = encrypt('latest-access')
        account.refreshTokenCiphertext = encrypt('latest-refresh')
        account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 3_600_000)
        return originalUpdateMany({ where: { id: 'missing' }, data: {} })
      }

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.client.upsertCollection).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: 'latest-access' }),
      )
      expect(decrypt(h.store.getAccount().accessTokenCiphertext)).toBe('latest-access')
      expect(decrypt(h.store.getAccount().refreshTokenCiphertext)).toBe('latest-refresh')
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
    })

    it('pauses the row when a CAS conflict finds the account no longer active', async () => {
      seedLinkedMappings()
      const account = h.store.getAccount()
      account.tokenExpiresAt = new Date(BASE_NOW.getTime() + 30_000)
      const row = h.store.seedOutbox()
      h.client.refreshAccessToken.mockResolvedValueOnce({ accessToken: 'new-access' })
      const originalUpdateMany = h.prisma.bangumiAccount.updateMany
      h.prisma.bangumiAccount.updateMany = async (args) => {
        if (args.data.accessTokenCiphertext !== undefined) {
          account.status = BangumiAccountStatus.NEEDS_REAUTH
          return { count: 0 }
        }
        return originalUpdateMany(args)
      }

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 0,
        lastError: null,
      })
      expect(h.client.upsertCollection).not.toHaveBeenCalled()
    })
  })

  describe('retries, classification, and status updates', () => {
    it.each([
      ['429', () => new BangumiRateLimitError('limited', 120_000), 120_000],
      ['429 without header', () => new BangumiHttpError(429, 'limited'), 60_000],
      ['500', () => new BangumiHttpError(500, 'server error'), 60_000],
      ['502', () => new BangumiHttpError(502, 'bad gateway'), 60_000],
      ['503', () => new BangumiHttpError(503, 'unavailable'), 60_000],
      ['timeout', () => new BangumiError('TIMEOUT', 'timed out'), 60_000],
      ['network', () => new BangumiError('NETWORK', 'network failed'), 60_000],
      ['rate-limited code', () => new BangumiError('RATE_LIMITED', 'limited'), 60_000],
    ])('backs off transient API errors: %s', async (_label, makeError, delayMs) => {
      seedLinkedMappings()
      h.store.getAccount().lastError = 'previous error'
      const row = h.store.seedOutbox()
      h.client.upsertCollection.mockRejectedValueOnce(makeError())

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 1,
        nextAttemptAt: new Date(BASE_NOW.getTime() + delayMs),
      })
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: 'previous error',
      })
    })

    it('uses exponential backoff for attempts 1-4 and fails permanently on attempt 5', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      const delays = [60_000, 120_000, 240_000, 480_000]
      h.client.upsertCollection.mockRejectedValue(new BangumiHttpError(500, 'server error'))

      for (let index = 0; index < delays.length; index += 1) {
        const target = h.store.getOutbox(row.seq)
        target.state = BangumiOutboxState.PENDING
        target.attempts = index
        target.nextAttemptAt = new Date(BASE_NOW.getTime())
        target.lastError = null

        await h.service.processOutbox(row.seq, BASE_NOW)

        expect(h.store.getOutbox(row.seq)).toMatchObject({
          state: BangumiOutboxState.PENDING,
          attempts: index + 1,
          nextAttemptAt: new Date(BASE_NOW.getTime() + (delays[index] ?? 0)),
        })
        expect(h.store.getOutbox(row.seq).lastError).toBe('server error')
        expect(h.store.getAccount().lastError).toBeNull()
      }

      const target = h.store.getOutbox(row.seq)
      target.state = BangumiOutboxState.PENDING
      target.attempts = 4
      target.nextAttemptAt = new Date(BASE_NOW.getTime())
      const next = h.store.seedOutbox()

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 5,
        lastError: 'Max attempts exceeded: server error',
      })
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: 'Max attempts exceeded: server error',
      })
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[next.seq]])
    })

    it('respects Retry-After when it exceeds the exponential backoff', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox({ attempts: 1 })
      h.client.upsertCollection.mockRejectedValueOnce(
        new BangumiRateLimitError('slow down', 300_000),
      )

      await h.service.processOutbox(row.seq, BASE_NOW)

      expect(h.store.getOutbox(row.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 2,
        nextAttemptAt: new Date(BASE_NOW.getTime() + 300_000),
      })
    })

    it.each([
      ['400', () => new BangumiHttpError(400, 'bad request')],
      ['403', () => new BangumiHttpError(403, 'forbidden')],
      ['404', () => new BangumiNotFoundError('not found')],
      ['422', () => new BangumiHttpError(422, 'unprocessable')],
      ['parse', () => new BangumiError('PARSE', 'bad payload')],
    ])('fails immediately on permanent API error: %s', async (_label, makeError) => {
      seedLinkedMappings()
      const row = h.store.seedOutbox({ attempts: 2 })
      const next = h.store.seedOutbox()
      h.client.upsertCollection.mockRejectedValueOnce(makeError())

      await h.service.processOutbox(row.seq, BASE_NOW)

      const stored = h.store.getOutbox(row.seq)
      expect(stored).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 3,
      })
      expect(stored.lastError).toBeTruthy()
      expect(stored.lastError?.length).toBeLessThanOrEqual(500)
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: stored.lastError,
      })
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[next.seq]])
    })

    it('keeps transient failures on the outbox row and clears account lastError on success', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      h.store.getAccount().lastError = 'previous error'
      h.client.upsertCollection.mockRejectedValueOnce(new BangumiHttpError(503, 'down'))

      await h.service.processOutbox(row.seq, BASE_NOW)
      expect(h.store.getOutbox(row.seq).lastError).toBe('down')
      expect(h.store.getAccount().lastError).toBe('previous error')

      const target = h.store.getOutbox(row.seq)
      target.state = BangumiOutboxState.PENDING
      target.nextAttemptAt = new Date(BASE_NOW.getTime() + 60_000)
      await h.service.processOutbox(row.seq, new Date(BASE_NOW.getTime() + 60_000))

      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
      expect(h.store.getOutbox(row.seq).lastError).toBeNull()
      expect(h.store.getAccount()).toMatchObject({
        lastError: null,
        lastSyncAt: new Date(BASE_NOW.getTime() + 60_000),
      })
    })

    it('continues processing even when best-effort next enqueue fails', async () => {
      seedLinkedMappings()
      const row = h.store.seedOutbox()
      const next = h.store.seedOutbox()
      h.jobs.enqueueBangumiSync.mockRejectedValueOnce(new Error('redis down'))

      await h.service.processOutbox(row.seq, BASE_NOW)
      expect(h.store.getOutbox(row.seq).state).toBe(BangumiOutboxState.DONE)
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[next.seq]])
    })
  })

  describe('sweeper recovery', () => {
    it('recovers stale PROCESSING rows with backoff and leaves fresher leases alone', async () => {
      seedLinkedMappings()
      h.store.getAccount().lastError = 'previous error'
      const stale = h.store.seedOutbox({
        state: BangumiOutboxState.PROCESSING,
        attempts: 1,
        updatedAt: new Date(BASE_NOW.getTime() - 10 * 60_000 - 1),
      })
      const boundary = h.store.seedOutbox({
        state: BangumiOutboxState.PROCESSING,
        updatedAt: new Date(BASE_NOW.getTime() - 10 * 60_000),
      })

      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 1,
        requeued: 0,
      })
      expect(h.store.getOutbox(stale.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 2,
        nextAttemptAt: new Date(BASE_NOW.getTime() + 120_000),
        lastError: STALE_PROCESSING_RETRY_REASON,
      })
      expect(h.store.getOutbox(boundary.seq).state).toBe(BangumiOutboxState.PROCESSING)
      expect(h.store.getAccount().lastError).toBe('previous error')
    })

    it('fails a stale row permanently when recovery would exceed max attempts', async () => {
      seedLinkedMappings()
      const stale = h.store.seedOutbox({
        state: BangumiOutboxState.PROCESSING,
        attempts: 4,
        updatedAt: new Date(BASE_NOW.getTime() - 11 * 60_000),
      })

      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 1,
        requeued: 0,
      })
      expect(h.store.getOutbox(stale.seq)).toMatchObject({
        state: BangumiOutboxState.FAILED,
        attempts: 5,
        lastError: STALE_PROCESSING_MAX_REASON,
      })
      expect(h.store.getAccount()).toMatchObject({
        status: BangumiAccountStatus.ACTIVE,
        lastError: STALE_PROCESSING_MAX_REASON,
      })
    })

    it('recovers stale leases for paused accounts without enqueueing their due rows', async () => {
      seedLinkedMappings()
      h.store.getAccount().status = BangumiAccountStatus.NEEDS_REAUTH
      const stale = h.store.seedOutbox({
        state: BangumiOutboxState.PROCESSING,
        updatedAt: new Date(BASE_NOW.getTime() - 11 * 60_000),
        nextAttemptAt: new Date(BASE_NOW.getTime() - 1_000),
      })
      const due = h.store.seedOutbox()

      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 1,
        requeued: 0,
      })
      expect(h.store.getOutbox(stale.seq)).toMatchObject({
        state: BangumiOutboxState.PENDING,
        attempts: 1,
      })
      expect(h.store.getOutbox(due.seq).state).toBe(BangumiOutboxState.PENDING)
      expect(h.jobs.enqueueBangumiSync).not.toHaveBeenCalled()
    })

    it('enqueues only due PENDING rows for ACTIVE accounts in seq order', async () => {
      h.store.seedAccount()
      h.store.seedAccount({ id: 'acct-2', userId: 'u2', bangumiUserId: 1002, username: 'bob' })
      h.store.getAccount('acct-2').status = BangumiAccountStatus.NEEDS_REAUTH
      h.store.seedOutbox({ seq: 1, state: BangumiOutboxState.DONE })
      h.store.seedOutbox({ seq: 2, state: BangumiOutboxState.FAILED })
      h.store.seedOutbox({ seq: 3, state: BangumiOutboxState.CANCELLED })
      h.store.seedOutbox({
        seq: 4,
        state: BangumiOutboxState.PROCESSING,
        updatedAt: new Date(BASE_NOW.getTime()),
      })
      h.store.seedOutbox({
        seq: 5,
        state: BangumiOutboxState.PENDING,
        nextAttemptAt: new Date(BASE_NOW.getTime() + 1),
      })
      h.store.seedOutbox({ seq: 20, state: BangumiOutboxState.PENDING })
      h.store.seedOutbox({ seq: 10, state: BangumiOutboxState.PENDING })
      h.store.seedOutbox({
        seq: 30,
        accountId: 'acct-2',
        state: BangumiOutboxState.PENDING,
      })

      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 0,
        requeued: 2,
      })
      expect(h.jobs.enqueueBangumiSync.mock.calls).toEqual([[10], [20]])
      expect(h.store.getOutbox(30).state).toBe(BangumiOutboxState.PENDING)
    })

    it('limits one sweep batch to 500 due rows in ascending seq order', async () => {
      h.store.seedAccount()
      for (let seq = 1; seq <= BANGUMI_SWEEP_BATCH_LIMIT + 1; seq += 1) {
        h.store.seedOutbox({ seq, state: BangumiOutboxState.PENDING })
      }

      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 0,
        requeued: BANGUMI_SWEEP_BATCH_LIMIT,
      })
      expect(h.jobs.enqueueBangumiSync).toHaveBeenCalledTimes(BANGUMI_SWEEP_BATCH_LIMIT)
      expect(h.jobs.enqueueBangumiSync.mock.calls[0]).toEqual([1])
      expect(h.jobs.enqueueBangumiSync.mock.calls.at(-1)).toEqual([BANGUMI_SWEEP_BATCH_LIMIT])
    })

    it('logs enqueue failures and keeps sweeping remaining rows', async () => {
      h.store.seedAccount()
      h.store.seedOutbox({ seq: 1 })
      h.store.seedOutbox({ seq: 2 })
      h.jobs.enqueueBangumiSync
        .mockImplementationOnce(() => {
          throw new Error('sync redis down')
        })
        .mockResolvedValueOnce(undefined)

      await expect(h.service.sweep(BASE_NOW)).resolves.toEqual({
        recovered: 0,
        requeued: 1,
      })
      expect(h.jobs.enqueueBangumiSync).toHaveBeenCalledTimes(2)
      expect(Logger.prototype.warn).toHaveBeenCalled()
    })
  })
})
