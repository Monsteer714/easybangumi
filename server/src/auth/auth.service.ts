import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common'
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2'
import { Prisma, Role, type User } from '@prisma/client'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import { SlidingWindowRateLimiter, type RateLimitRule } from '../common/sliding-window-limiter'
import { PrismaService } from '../prisma/prisma.service'
import {
  assertFeatureEnabled,
  isLocalMode,
  LOCAL_ADMIN_PASSWORD,
  LOCAL_ADMIN_USERNAME,
  LOCAL_MODE_DISABLED_MESSAGES,
} from './local-mode'

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const

// A fixed hash lets a login for an unknown username spend the same Argon2 work
// as a login for a real user, reducing username enumeration through timing.
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$CaoDJTSAIl4fauQE5d3RCg$BaGg0b8ykbiqbMMSovp6Fw7604KXuwaJgaDEFjmKiIs'

const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const LOGIN_PAIR_FAILURE_LIMIT = 5
const LOGIN_IP_FAILURE_LIMIT = 20
const LOGIN_USERNAME_FAILURE_LIMIT = 10
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000
const REGISTRATION_ATTEMPT_LIMIT = 10
const REGISTRATION_ATTEMPT_WINDOW_MS = 60 * 60 * 1000
const INVITE_CODE_LENGTH = 10
const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,32}$/

const USER_SUMMARY_SELECT = {
  id: true,
  username: true,
  name: true,
  role: true,
} satisfies Prisma.UserSelect

type UserSummary = Pick<User, 'id' | 'username' | 'name' | 'role'>

export interface SessionMeta {
  ip?: string | null
  userAgent?: string | null
}

export interface SessionTokens {
  token: string
  expiresAt: Date
}

export interface LoginResult {
  user: AuthUser
  token: string
  expiresAt: Date
}

export interface CreatedInvite {
  code: string
  expiresAt: Date
}

export interface SessionSummary {
  id: string
  createdAt: Date
  lastSeenAt: Date
  expiresAt: Date
  userAgent: string | null
  ip: string | null
}

export interface RevokeSessionResult {
  revoked: boolean
}

interface LoginThrottleKeys {
  pair: string
  ip: string
  username: string
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase()
}

function normalizeThrottleIp(ip: string | null | undefined): string {
  return typeof ip === 'string' && ip.trim().length > 0 ? ip.trim() : 'unknown'
}

function normalizeInviteCode(code: string): string {
  return code.trim()
}

function validateUsername(username: string): string {
  const normalized = normalizeUsername(username)
  if (!USERNAME_PATTERN.test(normalized)) {
    throw new BadRequestException('Invalid username')
  }
  return normalized
}

function validatePassword(password: string): string {
  if (password.length < 8 || password.length > 128) {
    throw new BadRequestException('Password must be between 8 and 128 characters')
  }
  return password
}

function validateDisplayName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length < 1 || trimmed.length > 40) {
    throw new BadRequestException('Display name must be between 1 and 40 characters')
  }
  return trimmed
}

function validateInviteCode(code: string): string {
  const normalized = normalizeInviteCode(code)
  if (normalized.length < 6 || normalized.length > 64) {
    throw new BadRequestException('Invalid invite code')
  }
  return normalized
}

function generateInviteCode(): string {
  let code = ''
  for (let index = 0; index < INVITE_CODE_LENGTH; index += 1) {
    code += INVITE_CODE_ALPHABET[randomInt(INVITE_CODE_ALPHABET.length)]
  }
  return code
}

function toAuthUser(user: UserSummary): AuthUser {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
  }
}

function normalizeMetaValue(value: string | null | undefined, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  return trimmed.slice(0, maxLength)
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

function buildLoginThrottleKeys(
  ip: string | null | undefined,
  username: string,
): LoginThrottleKeys {
  const normalizedIp = normalizeThrottleIp(ip)
  return {
    pair: `login:pair:${normalizedIp}:${username}`,
    ip: `login:ip:${normalizedIp}`,
    username: `login:username:${username}`,
  }
}

function loginThrottleRules(keys: LoginThrottleKeys): RateLimitRule[] {
  return [
    { key: keys.pair, limit: LOGIN_PAIR_FAILURE_LIMIT, windowMs: LOGIN_FAILURE_WINDOW_MS },
    { key: keys.ip, limit: LOGIN_IP_FAILURE_LIMIT, windowMs: LOGIN_FAILURE_WINDOW_MS },
    { key: keys.username, limit: LOGIN_USERNAME_FAILURE_LIMIT, windowMs: LOGIN_FAILURE_WINDOW_MS },
  ]
}

function throwTooManyRequests(message: string, retryAfterSeconds: number): never {
  throw new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      error: 'Too Many Requests',
      message,
      retryAfter: retryAfterSeconds,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  )
}

@Injectable()
export class AuthService {
  private readonly loginLimiter = new SlidingWindowRateLimiter()
  private readonly registrationLimiter = new SlidingWindowRateLimiter()

  constructor(private readonly prisma: PrismaService) {}

  hashPassword(password: string): Promise<string> {
    return argon2Hash(password, ARGON2_OPTIONS)
  }

  verifyPassword(password: string, passwordHash: string): Promise<boolean> {
    return argon2Verify(passwordHash, password)
  }

  async createSession(userId: string, meta: SessionMeta = {}): Promise<SessionTokens> {
    return this.createSessionRecord(this.prisma, userId, meta)
  }

  async validateSession(token: string): Promise<AuthUser | null> {
    if (typeof token !== 'string' || token.length === 0) return null

    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      select: {
        id: true,
        expiresAt: true,
        user: { select: USER_SUMMARY_SELECT },
      },
    })
    if (!session) return null

    const now = new Date()
    if (session.expiresAt.getTime() <= now.getTime()) {
      try {
        await this.prisma.session.deleteMany({ where: { id: session.id } })
      } catch {
        // An expired session is rejected even when its cleanup fails.
      }
      return null
    }

    this.touchSession(session.id, now)
    return toAuthUser(session.user)
  }

  async login(username: string, password: string, meta: SessionMeta = {}): Promise<LoginResult> {
    const normalizedUsername = normalizeUsername(username)
    const throttleKeys = buildLoginThrottleKeys(meta.ip, normalizedUsername)
    const throttle = this.loginLimiter.reserve(loginThrottleRules(throttleKeys), Date.now())
    if (!throttle.allowed) {
      throwTooManyRequests('Too many login attempts. Try again later.', throttle.retryAfterSeconds)
    }

    let credentialsFailed = false
    try {
      if (isLocalMode() && normalizedUsername === LOCAL_ADMIN_USERNAME) {
        await this.ensureLocalAdmin()
      }

      const user = await this.prisma.user.findUnique({ where: { username: normalizedUsername } })
      const storedHash = user?.passwordHash ?? DUMMY_PASSWORD_HASH
      const valid = await this.verifyPassword(password, storedHash).catch(() => false)

      if (!user || !valid) {
        credentialsFailed = true
        throw new UnauthorizedException('Invalid username or password')
      }

      const loginAt = new Date()
      await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: loginAt } })
      const session = await this.createSession(user.id, meta)

      // A successful login proves ownership of this username; keep per-IP
      // failures so a valid account cannot reset cross-username abuse.
      this.loginLimiter.clear(throttleKeys.pair)
      this.loginLimiter.clear(throttleKeys.username)

      return {
        user: toAuthUser(user),
        token: session.token,
        expiresAt: session.expiresAt,
      }
    } finally {
      if (!credentialsFailed) {
        throttle.reservation.release()
      }
    }
  }

  async logout(token: string): Promise<void> {
    if (typeof token !== 'string' || token.length === 0) return
    await this.prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } })
  }

  async registerWithInvite(
    code: string,
    username: string,
    password: string,
    name: string,
    meta: SessionMeta = {},
  ): Promise<LoginResult> {
    assertFeatureEnabled(LOCAL_MODE_DISABLED_MESSAGES.registration)
    const normalizedCode = validateInviteCode(code)
    const normalizedUsername = validateUsername(username)
    const validPassword = validatePassword(password)
    const displayName = validateDisplayName(name)
    const now = new Date()
    const codeHash = hashToken(normalizedCode)
    this.assertRegistrationAllowed(meta.ip, now.getTime())

    // Reject unknown or expired codes before paying for Argon2. The invite is
    // validated again inside the transaction, and only marked used after the
    // user and session are created, so a failed registration leaves it intact.
    const invite = await this.prisma.invite.findFirst({
      where: {
        codeHash,
        usedAt: null,
        usedById: null,
        expiresAt: { gt: now },
      },
      select: { id: true },
    })
    if (!invite) {
      throw new BadRequestException('Invalid or expired invite code')
    }

    const passwordHash = await this.hashPassword(validPassword)

    return this.prisma.$transaction(async (tx) => {
      const activeInvite = await tx.invite.findFirst({
        where: {
          codeHash,
          usedAt: null,
          usedById: null,
          expiresAt: { gt: now },
        },
        select: { id: true },
      })
      if (!activeInvite) {
        throw new BadRequestException('Invalid or expired invite code')
      }

      const existingUser = await tx.user.findUnique({
        where: { username: normalizedUsername },
        select: { id: true },
      })
      if (existingUser) {
        throw new ConflictException('Username is already taken')
      }

      const user = await tx.user.create({
        data: {
          username: normalizedUsername,
          name: displayName,
          passwordHash,
          lastLoginAt: now,
        },
        select: USER_SUMMARY_SELECT,
      })

      const claimed = await tx.invite.updateMany({
        where: {
          id: activeInvite.id,
          usedAt: null,
          usedById: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now, usedById: user.id },
      })
      if (claimed.count !== 1) {
        throw new BadRequestException('Invalid or expired invite code')
      }

      const session = await this.createSessionRecord(tx, user.id, meta)
      return {
        user: toAuthUser(user),
        token: session.token,
        expiresAt: session.expiresAt,
      }
    })
  }

  async createInvite(adminId: string, expiresInHours = 168): Promise<CreatedInvite> {
    assertFeatureEnabled(LOCAL_MODE_DISABLED_MESSAGES.inviteCreation)
    const hours = Math.trunc(expiresInHours)
    if (!Number.isFinite(hours) || hours < 1 || hours > 24 * 365) {
      throw new BadRequestException('Invite expiry must be between 1 and 8760 hours')
    }
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000)

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateInviteCode()
      try {
        await this.prisma.invite.create({
          data: {
            codeHash: hashToken(code),
            createdById: adminId,
            expiresAt,
          },
        })
        return { code, expiresAt }
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
      }
    }

    throw new InternalServerErrorException('Could not create an invite code')
  }

  async listSessions(userId: string): Promise<SessionSummary[]> {
    return this.prisma.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      select: {
        id: true,
        createdAt: true,
        lastSeenAt: true,
        expiresAt: true,
        userAgent: true,
        ip: true,
      },
      orderBy: { lastSeenAt: 'desc' },
    })
  }

  async revokeSession(userId: string, sessionId: string): Promise<RevokeSessionResult> {
    const result = await this.prisma.session.deleteMany({
      where: { id: sessionId, userId },
    })
    return { revoked: result.count > 0 }
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    keepToken?: string,
  ): Promise<void> {
    assertFeatureEnabled(LOCAL_MODE_DISABLED_MESSAGES.passwordChange)
    const validNewPassword = validatePassword(newPassword)
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    })
    if (!user) {
      throw new UnauthorizedException('Authentication required')
    }

    const valid = await this.verifyPassword(currentPassword, user.passwordHash).catch(() => false)
    if (!valid) {
      throw new BadRequestException('Current password is incorrect')
    }

    const passwordHash = await this.hashPassword(validNewPassword)
    const keepTokenHash = keepToken ? hashToken(keepToken) : null

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash } })
      await tx.session.deleteMany({
        where: keepTokenHash ? { userId, tokenHash: { not: keepTokenHash } } : { userId },
      })
    })
  }

  private async ensureLocalAdmin(): Promise<void> {
    const existing = await this.prisma.user.findUnique({
      where: { username: LOCAL_ADMIN_USERNAME },
      select: { id: true, role: true, passwordHash: true },
    })
    if (!existing) {
      const passwordHash = await this.hashPassword(LOCAL_ADMIN_PASSWORD)
      try {
        await this.prisma.user.create({
          data: {
            username: LOCAL_ADMIN_USERNAME,
            name: env.ADMIN_NAME.trim() || 'Admin',
            passwordHash,
            role: Role.ADMIN,
          },
        })
        return
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
      }
    }

    const current =
      existing ??
      (await this.prisma.user.findUnique({
        where: { username: LOCAL_ADMIN_USERNAME },
        select: { id: true, role: true, passwordHash: true },
      }))
    if (!current) {
      throw new InternalServerErrorException('Could not initialize the local administrator')
    }

    const valid = await this.verifyPassword(LOCAL_ADMIN_PASSWORD, current.passwordHash).catch(
      () => false,
    )
    if (current.role === Role.ADMIN && valid) return

    const data: Prisma.UserUpdateInput = { role: Role.ADMIN }
    if (!valid) {
      data.passwordHash = await this.hashPassword(LOCAL_ADMIN_PASSWORD)
    }
    if (data.passwordHash) {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: current.id }, data })
        await tx.session.deleteMany({ where: { userId: current.id } })
      })
    } else {
      await this.prisma.user.update({ where: { id: current.id }, data })
    }
  }

  private async createSessionRecord(
    client: Pick<PrismaService, 'session'>,
    userId: string,
    meta: SessionMeta,
  ): Promise<SessionTokens> {
    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + env.SESSION_TTL_DAYS * SESSION_TTL_MS)
    const session = await client.session.create({
      data: {
        tokenHash: hashToken(token),
        userId,
        expiresAt,
        userAgent: normalizeMetaValue(meta.userAgent, 512),
        ip: normalizeMetaValue(meta.ip, 128),
      },
      select: { expiresAt: true },
    })
    return { token, expiresAt: session.expiresAt }
  }

  private touchSession(sessionId: string, now: Date): void {
    try {
      void this.prisma.session
        .update({
          where: { id: sessionId },
          data: { lastSeenAt: now },
        })
        .catch(() => undefined)
    } catch {
      // Last-seen tracking is opportunistic and must not break authentication.
    }
  }

  private assertRegistrationAllowed(ip: string | null | undefined, now: number): void {
    const result = this.registrationLimiter.reserve(
      [
        {
          key: `register:ip:${normalizeThrottleIp(ip)}`,
          limit: REGISTRATION_ATTEMPT_LIMIT,
          windowMs: REGISTRATION_ATTEMPT_WINDOW_MS,
        },
      ],
      now,
    )
    if (!result.allowed) {
      throwTooManyRequests(
        'Too many registration attempts. Try again later.',
        result.retryAfterSeconds,
      )
    }
  }
}
