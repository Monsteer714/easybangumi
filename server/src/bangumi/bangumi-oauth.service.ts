import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { BangumiAccountStatus, BangumiOutboxState, Prisma } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'
import { JOBS_PORT, type JobsPort } from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'
import { BangumiClient, type BangumiCurrentUser, type BangumiTokenResponse } from './bangumi.client'
import type { BangumiOAuthConfig } from './bangumi.config'
import { isSafeBangumiReturnTo, type BangumiStartInput } from './bangumi-auth.dto'
import { bestEffortEnqueueBangumiSync } from './bangumi-outbox'
import { BANGUMI_OAUTH_CONFIG } from './bangumi.module'
import { encryptBangumiToken } from './token-crypto'

const STATE_TTL_MS = 10 * 60_000
const CALLBACK_RESULT_PARAMS = ['bangumi', 'bangumiError'] as const

export interface BangumiStatus {
  enabled: boolean
  linked: boolean
  bangumiUsername: string | null
  lastSyncAt: Date | null
  lastError: string | null
  pendingCount: number
  failedCount: number
  needsReauth: boolean
}

export interface BangumiStartResult {
  authorizeUrl: string
}

export interface BangumiRetryResult {
  requeued: number
}

export interface BangumiCallbackInput {
  state?: string
  code?: string
  error?: string
  userId: string | null
}

type CallbackOutcome =
  { kind: 'linked' } | { kind: 'reauth'; seqs: number[] } | { kind: 'conflict' }

type CallbackErrorCode =
  'state' | 'session' | 'disabled' | 'denied' | 'provider' | 'conflict' | 'exchange' | 'save'

function hashState(state: string): string {
  return createHash('sha256').update(state).digest('hex')
}

function readReturnTo(input: BangumiStartInput): string {
  if (input.returnTo === undefined) return '/'
  if (!isSafeBangumiReturnTo(input.returnTo)) {
    throw new BadRequestException('Invalid returnTo')
  }
  return input.returnTo
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

function callbackLocation(
  returnTo: string,
  result: { kind: 'linked' | 'reauth' } | { kind: 'error'; code: CallbackErrorCode },
): string {
  const safeReturnTo = isSafeBangumiReturnTo(returnTo) ? returnTo : '/'
  const url = new URL(safeReturnTo, 'http://easybangumi.invalid')
  for (const name of CALLBACK_RESULT_PARAMS) url.searchParams.delete(name)
  if (result.kind === 'error') {
    url.searchParams.set('bangumi', 'error')
    url.searchParams.set('bangumiError', result.code)
  } else {
    url.searchParams.set('bangumi', result.kind)
  }
  return `${url.pathname}${url.search}${url.hash}`
}

@Injectable()
export class BangumiOAuthService {
  private readonly logger = new Logger(BangumiOAuthService.name)

  constructor(
    private readonly prisma: PrismaService,
    @Inject(BANGUMI_OAUTH_CONFIG) private readonly config: BangumiOAuthConfig,
    private readonly bangumi: BangumiClient,
    @Inject(JOBS_PORT) private readonly jobs: JobsPort,
  ) {}

  async start(userId: string, input: BangumiStartInput): Promise<BangumiStartResult> {
    if (!this.config.enabled) {
      throw new ServiceUnavailableException('Bangumi OAuth is not configured')
    }
    const returnTo = readReturnTo(input)
    const account = await this.prisma.bangumiAccount.findUnique({
      where: { userId },
      select: { status: true },
    })
    if (account?.status === BangumiAccountStatus.ACTIVE) {
      throw new ConflictException('Bangumi account is already linked; unbind first')
    }

    const now = new Date()
    const state = randomBytes(32).toString('base64url')
    const stateHash = hashState(state)
    const expiresAt = new Date(now.getTime() + STATE_TTL_MS)
    const authorizeUrl = this.bangumi.buildAuthorizeUrl({
      clientId: this.config.clientId,
      redirectUri: this.config.redirectUri,
      authorizeUrl: this.config.authorizeUrl,
      state,
    })

    await this.prisma.bangumiOAuthState.deleteMany({
      where: { expiresAt: { lt: now } },
    })
    await this.prisma.bangumiOAuthState.create({
      data: { stateHash, userId, returnTo, expiresAt },
    })
    return { authorizeUrl }
  }

  async callback(input: BangumiCallbackInput): Promise<string> {
    if (!this.config.enabled) {
      return callbackLocation('/', { kind: 'error', code: 'disabled' })
    }

    if (typeof input.state !== 'string' || input.state.length === 0) {
      return callbackLocation('/', { kind: 'error', code: 'state' })
    }
    const stateHash = hashState(input.state)
    const row = await this.prisma.bangumiOAuthState.findUnique({
      where: { stateHash },
      select: { userId: true, returnTo: true, expiresAt: true, consumedAt: true },
    })
    const now = new Date()
    if (!row || row.consumedAt !== null || row.expiresAt.getTime() <= now.getTime()) {
      return callbackLocation('/', { kind: 'error', code: 'state' })
    }
    if (!input.userId || input.userId !== row.userId) {
      return callbackLocation(row.returnTo, { kind: 'error', code: 'session' })
    }
    const userId: string = input.userId

    const consumed = await this.prisma.bangumiOAuthState.updateMany({
      where: {
        stateHash,
        userId: row.userId,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: { consumedAt: now },
    })
    if (consumed.count === 0) {
      return callbackLocation('/', { kind: 'error', code: 'state' })
    }

    if (typeof input.error === 'string' && input.error.length > 0) {
      const code: CallbackErrorCode = input.error === 'access_denied' ? 'denied' : 'provider'
      return callbackLocation(row.returnTo, { kind: 'error', code })
    }
    if (typeof input.code !== 'string' || input.code.trim().length === 0) {
      return callbackLocation(row.returnTo, { kind: 'error', code: 'exchange' })
    }

    let tokens: BangumiTokenResponse
    let current: BangumiCurrentUser
    try {
      tokens = await this.bangumi.exchangeAuthorizationCode({
        code: input.code,
        clientId: this.config.clientId,
        clientSecret: this.config.clientSecret,
        redirectUri: this.config.redirectUri,
        tokenUrl: this.config.tokenUrl,
      })
      current = await this.bangumi.getCurrentUser(tokens.accessToken)
    } catch {
      return callbackLocation(row.returnTo, { kind: 'error', code: 'exchange' })
    }

    let accessTokenCiphertext: string
    let refreshTokenCiphertext: string | undefined
    try {
      accessTokenCiphertext = encryptBangumiToken(
        tokens.accessToken,
        this.config.tokenEncryptionKey,
      )
      refreshTokenCiphertext =
        tokens.refreshToken === undefined
          ? undefined
          : encryptBangumiToken(tokens.refreshToken, this.config.tokenEncryptionKey)
    } catch {
      return callbackLocation(row.returnTo, { kind: 'error', code: 'save' })
    }
    const tokenExpiresAt =
      tokens.expiresInSec === undefined ? null : new Date(Date.now() + tokens.expiresInSec * 1000)

    let outcome: CallbackOutcome
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.bangumiAccount.findUnique({
          where: { userId },
        })
        if (existing) {
          if (existing.bangumiUserId !== current.id) {
            return { kind: 'conflict' as const }
          }
          const pendingOrFailed = await tx.bangumiSyncOutbox.findMany({
            where: {
              accountId: existing.id,
              state: { in: [BangumiOutboxState.PENDING, BangumiOutboxState.FAILED] },
            },
            select: { seq: true, state: true },
            orderBy: { seq: 'asc' },
          })
          const failed = pendingOrFailed.filter((row) => row.state === BangumiOutboxState.FAILED)
          await tx.bangumiAccount.update({
            where: { id: existing.id },
            data: {
              username: current.username,
              nickname: current.nickname ?? null,
              accessTokenCiphertext,
              refreshTokenCiphertext:
                refreshTokenCiphertext === undefined
                  ? existing.refreshTokenCiphertext
                  : refreshTokenCiphertext,
              tokenExpiresAt,
              status: BangumiAccountStatus.ACTIVE,
              lastError: null,
            },
          })
          if (failed.length > 0) {
            await tx.bangumiSyncOutbox.updateMany({
              where: { accountId: existing.id, state: BangumiOutboxState.FAILED },
              data: {
                state: BangumiOutboxState.PENDING,
                attempts: 0,
                nextAttemptAt: now,
                lastError: null,
              },
            })
          }
          return {
            kind: 'reauth' as const,
            seqs: pendingOrFailed.map((row) => row.seq),
          }
        }

        const owner = await tx.bangumiAccount.findUnique({
          where: { bangumiUserId: current.id },
          select: { id: true },
        })
        if (owner) return { kind: 'conflict' as const }
        await tx.bangumiAccount.create({
          data: {
            userId,
            bangumiUserId: current.id,
            username: current.username,
            nickname: current.nickname ?? null,
            accessTokenCiphertext,
            refreshTokenCiphertext: refreshTokenCiphertext ?? null,
            tokenExpiresAt,
            status: BangumiAccountStatus.ACTIVE,
          },
        })
        return { kind: 'linked' as const }
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return callbackLocation(row.returnTo, { kind: 'error', code: 'conflict' })
      }
      return callbackLocation(row.returnTo, { kind: 'error', code: 'save' })
    }

    if (outcome.kind === 'conflict') {
      return callbackLocation(row.returnTo, { kind: 'error', code: 'conflict' })
    }
    if (outcome.kind === 'reauth') {
      this.enqueueBestEffort(outcome.seqs)
      return callbackLocation(row.returnTo, { kind: 'reauth' })
    }
    return callbackLocation(row.returnTo, { kind: 'linked' })
  }

  async status(userId: string): Promise<BangumiStatus> {
    const enabled = this.config.enabled
    const account = await this.prisma.bangumiAccount.findUnique({
      where: { userId },
      select: {
        id: true,
        username: true,
        lastSyncAt: true,
        lastError: true,
        status: true,
      },
    })
    if (!account) {
      return {
        enabled,
        linked: false,
        bangumiUsername: null,
        lastSyncAt: null,
        lastError: null,
        pendingCount: 0,
        failedCount: 0,
        needsReauth: false,
      }
    }
    const [pendingCount, failedCount] = await Promise.all([
      this.prisma.bangumiSyncOutbox.count({
        where: {
          accountId: account.id,
          state: { in: [BangumiOutboxState.PENDING, BangumiOutboxState.PROCESSING] },
        },
      }),
      this.prisma.bangumiSyncOutbox.count({
        where: { accountId: account.id, state: BangumiOutboxState.FAILED },
      }),
    ])
    return {
      enabled,
      linked: true,
      bangumiUsername: account.username,
      lastSyncAt: account.lastSyncAt,
      lastError: account.lastError,
      pendingCount,
      failedCount,
      needsReauth: account.status === BangumiAccountStatus.NEEDS_REAUTH,
    }
  }

  async unbind(userId: string): Promise<{ ok: true }> {
    await this.prisma.$transaction(async (tx) => {
      await tx.bangumiAccount.deleteMany({ where: { userId } })
      await tx.bangumiOAuthState.deleteMany({ where: { userId } })
    })
    return { ok: true }
  }

  async retry(userId: string): Promise<BangumiRetryResult> {
    if (!this.config.enabled) {
      throw new ServiceUnavailableException('Bangumi OAuth is not configured')
    }
    const account = await this.prisma.bangumiAccount.findUnique({
      where: { userId },
      select: { id: true, status: true },
    })
    if (!account) throw new NotFoundException('Bangumi account is not linked')
    if (account.status === BangumiAccountStatus.NEEDS_REAUTH) {
      throw new ConflictException('Bangumi account needs reauthorization')
    }

    const now = new Date()
    const result = await this.prisma.$transaction(async (tx) => {
      const pendingOrFailed = await tx.bangumiSyncOutbox.findMany({
        where: {
          accountId: account.id,
          state: { in: [BangumiOutboxState.PENDING, BangumiOutboxState.FAILED] },
        },
        select: { seq: true, state: true },
        orderBy: { seq: 'asc' },
      })
      const failed = pendingOrFailed.filter((row) => row.state === BangumiOutboxState.FAILED)
      let requeued = 0
      if (failed.length > 0) {
        const updated = await tx.bangumiSyncOutbox.updateMany({
          where: { accountId: account.id, state: BangumiOutboxState.FAILED },
          data: {
            state: BangumiOutboxState.PENDING,
            attempts: 0,
            nextAttemptAt: now,
            lastError: null,
          },
        })
        requeued = updated.count
        await tx.bangumiAccount.update({
          where: { id: account.id },
          data: { lastError: null },
        })
      }
      return {
        requeued,
        seqs: pendingOrFailed.map((row) => row.seq),
      }
    })
    this.enqueueBestEffort(result.seqs)
    return { requeued: result.requeued }
  }

  private enqueueBestEffort(seqs: number[]): void {
    bestEffortEnqueueBangumiSync(this.jobs, seqs, (seq) => {
      this.logger.warn(`Failed to enqueue Bangumi outbox event ${seq}`)
    })
  }
}
