import { z } from 'zod'
import type { BangumiStartInput } from '../../src/bangumi/bangumi-auth.dto'

import type {
  BangumiRetryResult,
  BangumiStartResult,
  BangumiStatus,
} from '../../src/bangumi/bangumi-oauth.service'
import { isoDate, responseSchema } from './common'

export const BangumiStartInputSchema = z
  .object({
    returnTo: z.string().optional(),
  })
  .describe(
    'Optional same-origin relative return path after OAuth callback',
  ) satisfies z.ZodType<BangumiStartInput>

export const BangumiStartResultSchema = responseSchema<BangumiStartResult>()(
  z.object({
    authorizeUrl: z.string().url(),
  }),
)

export const BangumiStatusSchema = responseSchema<BangumiStatus>()(
  z.object({
    enabled: z.boolean(),
    linked: z.boolean(),
    bangumiUsername: z.string().nullable(),
    lastSyncAt: isoDate.nullable(),
    lastError: z.string().nullable(),
    pendingCount: z.number().int(),
    failedCount: z.number().int(),
    needsReauth: z.boolean(),
  }),
)

export const BangumiRetryResultSchema = responseSchema<BangumiRetryResult>()(
  z.object({
    requeued: z.number().int(),
  }),
)

export const bangumiAuthSchemas = {
  BangumiStartInput: BangumiStartInputSchema,
  BangumiStartResult: BangumiStartResultSchema,
  BangumiStatus: BangumiStatusSchema,
  BangumiRetryResult: BangumiRetryResultSchema,
} as const
