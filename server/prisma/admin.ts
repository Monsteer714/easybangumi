import { Algorithm, hash, verify } from '@node-rs/argon2'
import { PrismaClient, Role, type Prisma } from '@prisma/client'
import { z } from 'zod'
import type { AppEnv } from '../src/common/env'

export const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const

// Keep in sync with the login policy in src/auth/dto.ts. A seeded account with
// a shorter password could never sign in.
export const SeedPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')

export const SeedUsernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, underscores, and hyphens')
  .transform((value) => value.toLowerCase())

export type UserResult = 'created' | 'updated' | 'unchanged' | 'skipped' | 'disabled'

export async function passwordMatches(existingHash: string, password: string): Promise<boolean> {
  try {
    return await verify(existingHash, password)
  } catch {
    return false
  }
}

export async function ensureAdmin(prisma: PrismaClient, env: AppEnv): Promise<UserResult> {
  const rawPassword = env.ADMIN_PASSWORD
  if (!rawPassword || rawPassword.trim().length === 0) {
    if (env.NODE_ENV === 'test') {
      console.warn('  ! ADMIN_PASSWORD is not set; skipping admin user in test mode')
      return 'skipped'
    }
    throw new Error(
      'ADMIN_PASSWORD is required to create the admin user. Set ADMIN_PASSWORD in server/.env before running the seed or admin bootstrap.',
    )
  }

  const passwordResult = SeedPasswordSchema.safeParse(rawPassword)
  if (!passwordResult.success) {
    throw new Error(
      `ADMIN_PASSWORD is invalid: ${passwordResult.error.issues[0]?.message ?? 'must be 8-128 characters'}`,
    )
  }
  const password = passwordResult.data

  const usernameResult = SeedUsernameSchema.safeParse(env.ADMIN_USERNAME)
  if (!usernameResult.success) {
    throw new Error(
      `ADMIN_USERNAME is invalid: ${usernameResult.error.issues[0]?.message ?? 'must be a valid username'}`,
    )
  }
  const username = usernameResult.data
  const name = env.ADMIN_NAME.trim() || username

  const existing = await prisma.user.findUnique({
    where: { username },
    select: { id: true, name: true, passwordHash: true, role: true },
  })

  if (!existing) {
    const passwordHash = await hash(password, ARGON2_OPTIONS)
    await prisma.user.create({
      data: { username, name, passwordHash, role: Role.ADMIN },
    })
    return 'created'
  }

  const data: Prisma.UserUpdateInput = { name, role: Role.ADMIN }
  if (!(await passwordMatches(existing.passwordHash, password))) {
    data.passwordHash = await hash(password, ARGON2_OPTIONS)
  }

  if (data.passwordHash || existing.name !== name || existing.role !== Role.ADMIN) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: existing.id }, data })
      if (data.passwordHash) {
        await tx.session.deleteMany({ where: { userId: existing.id } })
      }
    })
    return 'updated'
  }

  return 'unchanged'
}
