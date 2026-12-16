import { z } from 'zod'
import type {
  CreatedInvite,
  RevokeSessionResult,
  SessionSummary,
} from '../../src/auth/auth.service'
import type { AuthConfig } from '../../src/auth/local-mode'
import type { AuthUser } from '../../src/common/auth-user'
import { isoDate, responseSchema, RoleSchema } from './common'

export const AuthConfigSchema = responseSchema<AuthConfig>()(
  z.object({
    mode: z.enum(['local', 'production']),
    registrationEnabled: z.boolean(),
    inviteCreationEnabled: z.boolean(),
    passwordChangeEnabled: z.boolean(),
  }),
)

export const AuthUserSchema = responseSchema<AuthUser>()(
  z.object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    role: RoleSchema,
  }),
)

export const LoginInputSchema = z.object({
  username: z.string(),
  password: z.string(),
})

export const RegisterInputSchema = z.object({
  code: z.string(),
  username: z.string(),
  password: z.string(),
  name: z.string(),
})

export const CreateInviteInputSchema = z.object({
  expiresInHours: z.number().int().optional(),
})

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string(),
})

export const CreatedInviteSchema = responseSchema<CreatedInvite>()(
  z.object({
    code: z.string(),
    expiresAt: isoDate,
  }),
)

export const SessionSummarySchema = responseSchema<SessionSummary>()(
  z.object({
    id: z.string(),
    createdAt: isoDate,
    lastSeenAt: isoDate,
    expiresAt: isoDate,
    userAgent: z.string().nullable(),
    ip: z.string().nullable(),
  }),
)

export const RevokeSessionResultSchema = responseSchema<RevokeSessionResult>()(
  z.object({
    revoked: z.boolean(),
  }),
)

export const authSchemas = {
  AuthConfig: AuthConfigSchema,
  AuthUser: AuthUserSchema,
  LoginInput: LoginInputSchema,
  RegisterInput: RegisterInputSchema,
  CreateInviteInput: CreateInviteInputSchema,
  ChangePasswordInput: ChangePasswordInputSchema,
  CreatedInvite: CreatedInviteSchema,
  SessionSummary: SessionSummarySchema,
  RevokeSessionResult: RevokeSessionResultSchema,
} as const
