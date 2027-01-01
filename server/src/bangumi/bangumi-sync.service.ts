import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  BangumiAccountStatus,
  BangumiOutboxKind,
  BangumiOutboxState,
  LibraryStatus,
  type BangumiAccount,
  type BangumiSyncOutbox,
} from '@prisma/client'
import { JOBS_PORT, type JobsPort } from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'
import {
  BangumiClient,
  BangumiError,
  BangumiRateLimitError,
  type BangumiCollectionType,
  type BangumiTokenResponse,
} from './bangumi.client'
import type { BangumiOAuthConfig } from './bangumi.config'
import { BANGUMI_OAUTH_CONFIG } from './bangumi.module'
import { decryptBangumiToken, encryptBangumiToken } from './token-crypto'

export const BANGUMI_MAX_ATTEMPTS = 5
export const BANGUMI_BACKOFF_BASE_MS = 60_000
export const BANGUMI_REFRESH_SKEW_MS = 60_000
export const BANGUMI_STALE_PROCESSING_MS = 10 * 60_000
export const BANGUMI_SWEEP_BATCH_LIMIT = 500
const BANGUMI_ERROR_MAX_LENGTH = 500
const MAX_BANGUMI_ID = 2_147_483_647

export const MISSING_SUBJECT_MAPPING_REASON =
  'Missing Bangumi subject mapping for anime; run catalog sync/backfill'
export const MISSING_EPISODE_MAPPING_REASON =
  'Missing Bangumi episode mapping for episode; run episode backfill'
export const MALFORMED_EVENT_REASON = 'Invalid Bangumi sync event payload'
export const MISSING_REFRESH_TOKEN_REASON = 'Bangumi refresh token is missing; reauthorize required'
export const ACCESS_TOKEN_DECRYPT_REASON =
  'Bangumi access token could not be decrypted; reauthorize required'
export const REFRESH_TOKEN_DECRYPT_REASON =
  'Bangumi refresh token could not be decrypted; reauthorize required'
export const REFRESHED_TOKEN_REJECTED_REASON =
  'Bangumi rejected the refreshed access token; reauthorize required'
export const STALE_PROCESSING_RETRY_REASON = 'Processing lease expired; retry scheduled'
export const STALE_PROCESSING_MAX_REASON =
  'Max attempts exceeded: processing lease expired; manual retry required'

type FailureKind = 'transient' | 'permanent' | 'needs_reauth' | 'paused'

class SyncFailure extends Error {
  readonly kind: FailureKind
  readonly retryAfterMs?: number

  constructor(kind: FailureKind, message: string, retryAfterMs?: number) {
    super(message)
    this.name = 'BangumiSyncFailure'
    this.kind = kind
    this.retryAfterMs = retryAfterMs
  }
}

type OutboxRow = Pick<
  BangumiSyncOutbox,
  | 'seq'
  | 'accountId'
  | 'kind'
  | 'animeId'
  | 'episodeId'
  | 'status'
  | 'state'
  | 'attempts'
  | 'nextAttemptAt'
  | 'lastError'
>

interface CollectionTarget {
  subjectId: number
  type: BangumiCollectionType
}

type EpisodeTarget =
  | { kind: 'cancelled' }
  | { kind: 'target'; subjectId: number; episodeId: number; collectionType: BangumiCollectionType }

interface AccessTokenResult {
  accessToken: string
  refreshed: boolean
}

export function bangumiBackoffMs(failedAttempts: number, retryAfterMs?: number): number {
  const attempt = Math.min(Math.max(1, failedAttempts), BANGUMI_MAX_ATTEMPTS)
  const base = BANGUMI_BACKOFF_BASE_MS * 2 ** (attempt - 1)
  const retryAfter =
    typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs)
      ? Math.max(0, Math.ceil(retryAfterMs))
      : 0
  return Math.max(base, retryAfter)
}

export function collectionTypeForStatus(status: LibraryStatus): BangumiCollectionType {
  switch (status) {
    case LibraryStatus.WATCHING:
      return 3
    case LibraryStatus.WISH:
      return 1
    case LibraryStatus.DONE:
      return 2
    default:
      throw new Error(`Unsupported Bangumi library status: ${String(status)}`)
  }
}

function isValidBangumiId(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_BANGUMI_ID
  )
}

function truncateError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const normalized = message.replace(/\s+/g, ' ').trim()
  if (normalized.length <= BANGUMI_ERROR_MAX_LENGTH) return normalized
  return normalized.slice(0, BANGUMI_ERROR_MAX_LENGTH)
}

function isUnauthorizedError(error: unknown): boolean {
  return error instanceof BangumiError && error.status === 401
}

function retryAfterMsOf(error: BangumiError): number | undefined {
  return error.retryAfterMs
}

@Injectable()
export class BangumiSyncService {
  private readonly logger = new Logger(BangumiSyncService.name)
  private readonly refreshing = new Map<string, Promise<AccessTokenResult | null>>()

  constructor(
    private readonly prisma: PrismaService,
    @Inject(BANGUMI_OAUTH_CONFIG) private readonly config: BangumiOAuthConfig,
    private readonly bangumi: BangumiClient,
    @Inject(JOBS_PORT) private readonly jobs: JobsPort,
  ) {}

  async processOutbox(outboxId: number, now = new Date()): Promise<void> {
    if (!this.config.enabled) return

    const row = await this.prisma.bangumiSyncOutbox.findUnique({
      where: { seq: outboxId },
    })
    if (!row || row.state !== BangumiOutboxState.PENDING) return
    if (row.nextAttemptAt.getTime() > now.getTime()) return

    const earlier = await this.prisma.bangumiSyncOutbox.count({
      where: {
        accountId: row.accountId,
        seq: { lt: row.seq },
        state: { in: [BangumiOutboxState.PENDING, BangumiOutboxState.PROCESSING] },
      },
    })
    if (earlier > 0) return

    const account = await this.prisma.bangumiAccount.findUnique({
      where: { id: row.accountId },
      select: { id: true, status: true },
    })
    if (!account || account.status !== BangumiAccountStatus.ACTIVE) return

    const claimed = await this.prisma.bangumiSyncOutbox.updateMany({
      where: {
        seq: row.seq,
        state: BangumiOutboxState.PENDING,
        nextAttemptAt: { lte: now },
      },
      data: { state: BangumiOutboxState.PROCESSING },
    })
    if (claimed.count === 0) return

    const claimedRow = await this.prisma.bangumiSyncOutbox.findUnique({
      where: { seq: row.seq },
    })
    if (!claimedRow || claimedRow.state !== BangumiOutboxState.PROCESSING) return

    try {
      const outcome = await this.executeRow(claimedRow, now)
      if (outcome === 'cancelled') {
        const updated = await this.markCancelled(claimedRow.seq)
        if (updated) await this.enqueueNextPendingForAccount(claimedRow.accountId, now)
        return
      }
      const updated = await this.markDone(claimedRow.seq, claimedRow.accountId, now)
      if (updated) await this.enqueueNextPendingForAccount(claimedRow.accountId, now)
    } catch (error) {
      if (!(error instanceof SyncFailure)) throw error
      await this.handleFailure(claimedRow, error, now)
    }
  }

  async sweep(now = new Date()): Promise<{ recovered: number; requeued: number }> {
    if (!this.config.enabled) return { recovered: 0, requeued: 0 }

    const staleBefore = new Date(now.getTime() - BANGUMI_STALE_PROCESSING_MS)
    const staleRows = await this.prisma.bangumiSyncOutbox.findMany({
      where: {
        state: BangumiOutboxState.PROCESSING,
        updatedAt: { lt: staleBefore },
      },
      orderBy: { seq: 'asc' },
      take: BANGUMI_SWEEP_BATCH_LIMIT,
      select: { seq: true, accountId: true, attempts: true },
    })

    let recovered = 0
    for (const row of staleRows) {
      const attempts = row.attempts + 1
      if (attempts >= BANGUMI_MAX_ATTEMPTS) {
        const updated = await this.markFailed(
          row.seq,
          row.accountId,
          attempts,
          STALE_PROCESSING_MAX_REASON,
          BangumiAccountStatus.ACTIVE,
        )
        if (updated) recovered += 1
      } else {
        const updated = await this.prisma.bangumiSyncOutbox.updateMany({
          where: { seq: row.seq, state: BangumiOutboxState.PROCESSING },
          data: {
            state: BangumiOutboxState.PENDING,
            attempts,
            nextAttemptAt: new Date(now.getTime() + bangumiBackoffMs(attempts)),
            lastError: STALE_PROCESSING_RETRY_REASON,
          },
        })
        if (updated.count > 0) recovered += 1
      }
    }

    const dueRows = await this.prisma.bangumiSyncOutbox.findMany({
      where: {
        state: BangumiOutboxState.PENDING,
        nextAttemptAt: { lte: now },
        account: { status: BangumiAccountStatus.ACTIVE },
      },
      orderBy: { seq: 'asc' },
      take: BANGUMI_SWEEP_BATCH_LIMIT,
      select: { seq: true },
    })

    let requeued = 0
    for (const row of dueRows) {
      try {
        await this.jobs.enqueueBangumiSync(row.seq)
        requeued += 1
      } catch {
        this.logger.warn(`Failed to enqueue Bangumi outbox event ${row.seq}`)
      }
    }
    return { recovered, requeued }
  }

  private async executeRow(row: OutboxRow, now: Date): Promise<'done' | 'cancelled'> {
    const account = await this.prisma.bangumiAccount.findUnique({
      where: { id: row.accountId },
      select: { id: true, userId: true, status: true },
    })
    if (!account || account.status !== BangumiAccountStatus.ACTIVE) {
      throw new SyncFailure('paused', 'Bangumi account is not active')
    }

    if (row.kind === BangumiOutboxKind.COLLECTION_STATUS) {
      const target = await this.resolveCollectionTarget(row)
      await this.withAccessToken(account.id, now, async (accessToken) => {
        await this.bangumi.upsertCollection({
          subjectId: target.subjectId,
          type: target.type,
          accessToken,
        })
      })
      return 'done'
    }

    if (row.kind === BangumiOutboxKind.EPISODE_WATCHED) {
      const target = await this.resolveEpisodeTarget(row, account.userId)
      if (target.kind === 'cancelled') return 'cancelled'
      await this.withAccessToken(account.id, now, async (accessToken) => {
        await this.bangumi.upsertCollection({
          subjectId: target.subjectId,
          type: target.collectionType,
          accessToken,
        })
        await this.bangumi.markEpisodeWatched({
          subjectId: target.subjectId,
          episodeId: target.episodeId,
          accessToken,
        })
      })
      return 'done'
    }

    throw new SyncFailure('permanent', MALFORMED_EVENT_REASON)
  }

  private async resolveCollectionTarget(row: OutboxRow): Promise<CollectionTarget> {
    const anime = await this.prisma.anime.findUnique({
      where: { id: row.animeId },
      select: { bangumiId: true },
    })
    if (!anime || !isValidBangumiId(anime.bangumiId)) {
      throw new SyncFailure('permanent', MISSING_SUBJECT_MAPPING_REASON)
    }
    if (row.status === null) {
      throw new SyncFailure('permanent', MALFORMED_EVENT_REASON)
    }
    let type: BangumiCollectionType
    try {
      type = collectionTypeForStatus(row.status)
    } catch {
      throw new SyncFailure('permanent', MALFORMED_EVENT_REASON)
    }
    return { subjectId: anime.bangumiId, type }
  }

  private async resolveEpisodeTarget(row: OutboxRow, userId: string): Promise<EpisodeTarget> {
    if (!row.episodeId) throw new SyncFailure('permanent', MALFORMED_EVENT_REASON)

    const episode = await this.prisma.episode.findUnique({
      where: { id: row.episodeId },
      select: {
        animeId: true,
        bangumiEpisodeId: true,
        anime: { select: { bangumiId: true } },
      },
    })
    if (!episode || episode.animeId !== row.animeId) {
      throw new SyncFailure('permanent', MALFORMED_EVENT_REASON)
    }
    if (!isValidBangumiId(episode.anime.bangumiId)) {
      throw new SyncFailure('permanent', MISSING_SUBJECT_MAPPING_REASON)
    }
    if (!isValidBangumiId(episode.bangumiEpisodeId)) {
      throw new SyncFailure('permanent', MISSING_EPISODE_MAPPING_REASON)
    }

    const entry = await this.prisma.libraryEntry.findUnique({
      where: { userId_animeId: { userId, animeId: row.animeId } },
      select: { status: true },
    })
    if (!entry) return { kind: 'cancelled' }

    let collectionType: BangumiCollectionType
    try {
      collectionType = collectionTypeForStatus(entry.status)
    } catch {
      throw new SyncFailure('permanent', MALFORMED_EVENT_REASON)
    }
    return {
      kind: 'target',
      subjectId: episode.anime.bangumiId,
      episodeId: episode.bangumiEpisodeId,
      collectionType,
    }
  }

  private async withAccessToken(
    accountId: string,
    now: Date,
    operation: (accessToken: string) => Promise<void>,
  ): Promise<void> {
    const initial = await this.getValidAccessToken(accountId, false, now)
    if (!initial) {
      throw new SyncFailure('paused', 'Bangumi account is not active')
    }
    try {
      await operation(initial.accessToken)
      return
    } catch (error) {
      if (!isUnauthorizedError(error)) {
        throw this.apiErrorToFailure(error)
      }
      if (initial.refreshed) {
        throw new SyncFailure('needs_reauth', REFRESHED_TOKEN_REJECTED_REASON)
      }
    }

    const refreshed = await this.getValidAccessToken(accountId, true, now)
    if (!refreshed) {
      throw new SyncFailure('paused', 'Bangumi account is not active')
    }
    try {
      await operation(refreshed.accessToken)
      return
    } catch (error) {
      if (isUnauthorizedError(error)) {
        throw new SyncFailure('needs_reauth', REFRESHED_TOKEN_REJECTED_REASON)
      }
      throw this.apiErrorToFailure(error)
    }
  }

  private async getValidAccessToken(
    accountId: string,
    forceRefresh: boolean,
    now: Date,
  ): Promise<AccessTokenResult | null> {
    const account = await this.prisma.bangumiAccount.findUnique({
      where: { id: accountId },
    })
    if (!account || account.status !== BangumiAccountStatus.ACTIVE) return null

    const expiresSoon =
      account.tokenExpiresAt !== null &&
      account.tokenExpiresAt.getTime() <= now.getTime() + BANGUMI_REFRESH_SKEW_MS
    if (!forceRefresh && !expiresSoon) {
      return { accessToken: this.decryptAccessToken(account), refreshed: false }
    }

    const pending = this.refreshing.get(accountId)
    if (pending) return pending
    const promise = this.performTokenRefresh(accountId, forceRefresh, now)
    this.refreshing.set(accountId, promise)
    try {
      return await promise
    } finally {
      if (this.refreshing.get(accountId) === promise) this.refreshing.delete(accountId)
    }
  }

  private async performTokenRefresh(
    accountId: string,
    forceRefresh: boolean,
    now: Date,
  ): Promise<AccessTokenResult | null> {
    const config = this.requireEnabledConfig()
    const account = await this.prisma.bangumiAccount.findUnique({
      where: { id: accountId },
    })
    if (!account || account.status !== BangumiAccountStatus.ACTIVE) return null

    const stillExpiresSoon =
      account.tokenExpiresAt !== null &&
      account.tokenExpiresAt.getTime() <= now.getTime() + BANGUMI_REFRESH_SKEW_MS
    if (!forceRefresh && !stillExpiresSoon) {
      return { accessToken: this.decryptAccessToken(account), refreshed: false }
    }

    if (!account.refreshTokenCiphertext) {
      throw new SyncFailure('needs_reauth', MISSING_REFRESH_TOKEN_REASON)
    }
    let refreshToken: string
    try {
      refreshToken = decryptBangumiToken(account.refreshTokenCiphertext, config.tokenEncryptionKey)
    } catch {
      throw new SyncFailure('needs_reauth', REFRESH_TOKEN_DECRYPT_REASON)
    }

    let response: BangumiTokenResponse
    try {
      response = await this.bangumi.refreshAccessToken({
        refreshToken,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        tokenUrl: config.tokenUrl,
      })
    } catch (error) {
      throw this.refreshErrorToFailure(error)
    }

    let accessTokenCiphertext: string
    let refreshTokenCiphertext: string | null
    try {
      accessTokenCiphertext = encryptBangumiToken(response.accessToken, config.tokenEncryptionKey)
      refreshTokenCiphertext =
        response.refreshToken === undefined
          ? account.refreshTokenCiphertext
          : encryptBangumiToken(response.refreshToken, config.tokenEncryptionKey)
    } catch {
      throw new SyncFailure('permanent', 'Bangumi token could not be stored safely')
    }
    const tokenExpiresAt =
      response.expiresInSec === undefined
        ? null
        : new Date(now.getTime() + response.expiresInSec * 1000)

    const updated = await this.prisma.bangumiAccount.updateMany({
      where: {
        id: account.id,
        status: BangumiAccountStatus.ACTIVE,
        accessTokenCiphertext: account.accessTokenCiphertext,
        refreshTokenCiphertext: account.refreshTokenCiphertext,
      },
      data: { accessTokenCiphertext, refreshTokenCiphertext, tokenExpiresAt },
    })
    if (updated.count > 0) {
      return { accessToken: response.accessToken, refreshed: true }
    }

    const latest = await this.prisma.bangumiAccount.findUnique({ where: { id: account.id } })
    if (!latest || latest.status !== BangumiAccountStatus.ACTIVE) return null
    return { accessToken: this.decryptAccessToken(latest), refreshed: true }
  }

  private decryptAccessToken(account: Pick<BangumiAccount, 'accessTokenCiphertext'>): string {
    const config = this.requireEnabledConfig()
    try {
      return decryptBangumiToken(account.accessTokenCiphertext, config.tokenEncryptionKey)
    } catch {
      throw new SyncFailure('needs_reauth', ACCESS_TOKEN_DECRYPT_REASON)
    }
  }

  private requireEnabledConfig(): Extract<BangumiOAuthConfig, { enabled: true }> {
    if (!this.config.enabled) {
      throw new SyncFailure('paused', 'Bangumi OAuth is not configured')
    }
    return this.config
  }

  private apiErrorToFailure(error: unknown): SyncFailure {
    if (error instanceof BangumiRateLimitError) {
      return new SyncFailure('transient', truncateError(error), error.retryAfterMs)
    }
    if (error instanceof BangumiError) {
      const status = error.status
      if (error.code === 'RATE_LIMITED' || status === 429) {
        return new SyncFailure('transient', truncateError(error), retryAfterMsOf(error))
      }
      if (status === 401) {
        return new SyncFailure('needs_reauth', truncateError(error))
      }
      if (status !== undefined && status >= 500) {
        return new SyncFailure('transient', truncateError(error), retryAfterMsOf(error))
      }
      if (error.code === 'TIMEOUT' || error.code === 'NETWORK') {
        return new SyncFailure('transient', truncateError(error))
      }
      return new SyncFailure('permanent', truncateError(error))
    }
    throw error
  }

  private refreshErrorToFailure(error: unknown): SyncFailure {
    if (error instanceof BangumiRateLimitError) {
      return new SyncFailure(
        'transient',
        truncateError(new Error(`Bangumi token refresh failed: ${error.message}`)),
        error.retryAfterMs,
      )
    }
    if (error instanceof BangumiError) {
      const message = truncateError(new Error(`Bangumi token refresh failed: ${error.message}`))
      const status = error.status
      if (error.code === 'RATE_LIMITED' || status === 429) {
        return new SyncFailure('transient', message, retryAfterMsOf(error))
      }
      if (status === 400 || status === 401 || status === 403) {
        return new SyncFailure('needs_reauth', message)
      }
      if (status !== undefined && status >= 500) {
        return new SyncFailure('transient', message, retryAfterMsOf(error))
      }
      if (error.code === 'TIMEOUT' || error.code === 'NETWORK') {
        return new SyncFailure('transient', message)
      }
      return new SyncFailure('permanent', message)
    }
    throw error
  }

  private async markDone(seq: number, accountId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.bangumiSyncOutbox.updateMany({
        where: { seq, state: BangumiOutboxState.PROCESSING },
        data: { state: BangumiOutboxState.DONE, lastError: null },
      })
      if (updated.count === 0) return false
      await tx.bangumiAccount.updateMany({
        where: { id: accountId },
        data: { lastSyncAt: now, lastError: null },
      })
      return true
    })
  }

  private async markCancelled(seq: number): Promise<boolean> {
    const updated = await this.prisma.bangumiSyncOutbox.updateMany({
      where: { seq, state: BangumiOutboxState.PROCESSING },
      data: { state: BangumiOutboxState.CANCELLED, lastError: null },
    })
    return updated.count > 0
  }

  private async handleFailure(row: OutboxRow, failure: SyncFailure, now: Date): Promise<void> {
    if (failure.kind === 'paused') {
      await this.prisma.bangumiSyncOutbox.updateMany({
        where: { seq: row.seq, state: BangumiOutboxState.PROCESSING },
        data: { state: BangumiOutboxState.PENDING },
      })
      return
    }

    const attempts = row.attempts + 1
    const message = truncateError(failure)
    if (failure.kind === 'needs_reauth') {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.bangumiSyncOutbox.updateMany({
          where: { seq: row.seq, state: BangumiOutboxState.PROCESSING },
          data: { state: BangumiOutboxState.FAILED, attempts, lastError: message },
        })
        if (updated.count === 0) return
        await tx.bangumiAccount.updateMany({
          where: { id: row.accountId },
          data: { status: BangumiAccountStatus.NEEDS_REAUTH, lastError: message },
        })
      })
      return
    }

    if (failure.kind === 'permanent' || attempts >= BANGUMI_MAX_ATTEMPTS) {
      const finalMessage =
        failure.kind === 'permanent'
          ? message
          : truncateError(new Error(`Max attempts exceeded: ${message}`))
      const updated = await this.markFailed(
        row.seq,
        row.accountId,
        attempts,
        finalMessage,
        BangumiAccountStatus.ACTIVE,
      )
      if (updated) await this.enqueueNextPendingForAccount(row.accountId, now)
      return
    }

    await this.prisma.bangumiSyncOutbox.updateMany({
      where: { seq: row.seq, state: BangumiOutboxState.PROCESSING },
      data: {
        state: BangumiOutboxState.PENDING,
        attempts,
        nextAttemptAt: new Date(now.getTime() + bangumiBackoffMs(attempts, failure.retryAfterMs)),
        lastError: message,
      },
    })
  }

  private async markFailed(
    seq: number,
    accountId: string,
    attempts: number,
    message: string,
    updateAccountStatus: BangumiAccountStatus,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.bangumiSyncOutbox.updateMany({
        where: { seq, state: BangumiOutboxState.PROCESSING },
        data: { state: BangumiOutboxState.FAILED, attempts, lastError: message },
      })
      if (updated.count === 0) return false
      await tx.bangumiAccount.updateMany({
        where: { id: accountId, status: updateAccountStatus },
        data: { lastError: message },
      })
      return true
    })
  }

  private async enqueueNextPendingForAccount(accountId: string, now: Date): Promise<void> {
    const next = await this.prisma.bangumiSyncOutbox.findFirst({
      where: { accountId, state: BangumiOutboxState.PENDING },
      orderBy: { seq: 'asc' },
      select: { seq: true, nextAttemptAt: true },
    })
    if (!next || next.nextAttemptAt.getTime() > now.getTime()) return
    try {
      await this.jobs.enqueueBangumiSync(next.seq)
    } catch {
      this.logger.warn(`Failed to enqueue Bangumi outbox event ${next.seq}`)
    }
  }
}
