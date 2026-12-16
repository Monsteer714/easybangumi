import { z } from 'zod'
import { LOCAL_ADMIN_PASSWORD, LOCAL_ADMIN_USERNAME } from './local-mode'

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, underscores, and hyphens')
  .transform((value) => value.toLowerCase())

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, 'Display name is required')
  .max(40, 'Display name must be at most 40 characters')

export const inviteCodeSchema = z
  .string()
  .trim()
  .min(6, 'Invite code must be at least 6 characters')
  .max(64, 'Invite code must be at most 64 characters')

export const loginSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
})

// Local mode accepts the fixed admin/admin credentials without loosening the
// production login policy or the 8-character minimum for other accounts.
export const localLoginSchema = z
  .object({
    username: usernameSchema,
    password: z
      .string()
      .min(1, 'Password is required')
      .max(128, 'Password must be at most 128 characters'),
  })
  .superRefine((value, ctx) => {
    if (value.username === LOCAL_ADMIN_USERNAME && value.password === LOCAL_ADMIN_PASSWORD) {
      return
    }
    if (value.password.length < 8) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['password'],
        message: 'Password must be at least 8 characters',
      })
    }
  })

export const registerSchema = z.object({
  code: inviteCodeSchema,
  username: usernameSchema,
  password: passwordSchema,
  name: displayNameSchema,
})

export const createInviteSchema = z
  .object({
    expiresInHours: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 365)
      .optional(),
  })
  .default({})

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: passwordSchema,
})

export const sessionIdSchema = z.string().trim().min(1).max(64)

export type LoginInput = z.infer<typeof loginSchema>
export type RegisterInput = z.infer<typeof registerSchema>
export type CreateInviteInput = z.infer<typeof createInviteSchema>
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>
