import 'dotenv/config'
import { isIP } from 'node:net'
import { z } from 'zod'
import { bangumiOAuthEnvShape, parseBangumiOAuthConfig } from '../bangumi/bangumi.config'

const TRUST_PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal'])

export function parseTrustProxy(value: string): false | string | string[] {
  const normalized = value.trim()
  const lower = normalized.toLowerCase()

  if (normalized.length === 0 || lower === 'loopback') return 'loopback'
  if (lower === 'false') return false
  if (lower === 'true') {
    throw new Error(
      'TRUST_PROXY=true trusts arbitrary X-Forwarded-For headers; use false, loopback, or explicit proxy IP/CIDR entries',
    )
  }

  const entries = normalized
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  if (entries.length === 0) return 'loopback'

  const parsed: string[] = []
  for (const entry of entries) {
    const entryLower = entry.toLowerCase()
    if (TRUST_PROXY_NAMES.has(entryLower)) {
      parsed.push(entryLower)
      continue
    }

    const slash = entry.indexOf('/')
    const address = slash === -1 ? entry : entry.slice(0, slash)
    const family = isIP(address)
    if (family === 0) {
      throw new Error(
        `TRUST_PROXY entry "${entry}" is not an IP address, CIDR range, or known proxy name`,
      )
    }

    if (slash === -1) {
      parsed.push(address)
      continue
    }

    const prefixText = entry.slice(slash + 1)
    const maxPrefix = family === 4 ? 32 : 128
    if (!/^\d{1,3}$/.test(prefixText) || Number(prefixText) < 1 || Number(prefixText) > maxPrefix) {
      throw new Error(
        `TRUST_PROXY CIDR "${entry}" must use a prefix between 1 and ${maxPrefix}; /0 trusts every address`,
      )
    }
    parsed.push(`${address}/${Number(prefixText)}`)
  }

  return parsed.length === 1 ? parsed[0] : parsed
}

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_MODE: z.enum(['local', 'production']).default('production'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z
      .string()
      .min(1)
      .default('postgresql://easybangumi:easybangumi@127.0.0.1:5432/easybangumi?schema=public'),
    REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
    WEB_ORIGIN: z.string().default('http://localhost:5173'),
    // Only these peers may supply X-Forwarded-For. Keep the default narrow and
    // list the reverse proxy address/CIDR when one is in front of the API.
    TRUST_PROXY: z
      .string()
      .default('loopback')
      .transform((value, ctx) => {
        try {
          return parseTrustProxy(value)
        } catch (error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: error instanceof Error ? error.message : 'Invalid TRUST_PROXY value',
          })
          return z.NEVER
        }
      }),
    SESSION_COOKIE: z.string().default('eb_session'),
    SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
    COOKIE_SECURE: z
      .string()
      .optional()
      .transform((value) => value === 'true'),
    ADMIN_USERNAME: z.string().default('admin'),
    ADMIN_PASSWORD: z.string().optional(),
    ADMIN_NAME: z.string().default('Admin'),
    MEDIA_ROOT: z.string().default('./storage'),
    BANGUMI_USER_AGENT: z.string().default('EasyBangumi/0.1 (private project)'),
    BANGUMI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(120_000),
    ...bangumiOAuthEnvShape,
    QBITTORRENT_URL: z.string().default('http://127.0.0.1:8080'),
    QBITTORRENT_USERNAME: z.string().default('admin'),
    QBITTORRENT_PASSWORD: z.string().default(''),
    QBITTORRENT_CATEGORY: z.string().default('easybangumi'),
    FFMPEG_PATH: z.string().default('ffmpeg'),
    FFPROBE_PATH: z.string().default('ffprobe'),
    TRANSCODE_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
    ACQUISITION_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(3),
    // Stalled-download policy. A zero-progress torrent that still has peers may
    // recover; only fail quickly when it is clearly below the minimum progress.
    DOWNLOAD_NO_SEED_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(86_400_000)
      .default(30 * 60_000),
    DOWNLOAD_STALL_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(86_400_000)
      .default(60 * 60_000),
    DOWNLOAD_STALL_MIN_PROGRESS: z.coerce.number().int().min(0).max(100).default(5),
    DOWNLOAD_MAX_MS: z.coerce
      .number()
      .int()
      .min(3_600_000)
      .max(7 * 24 * 60 * 60_000)
      .default(24 * 60 * 60_000),
  })
  .superRefine((value, ctx) => {
    if (value.APP_MODE === 'local') {
      if (value.NODE_ENV === 'production') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['APP_MODE'],
          message:
            'APP_MODE=local requires NODE_ENV to be development or test; NODE_ENV=production requires APP_MODE=production',
        })
      }
      if (value.COOKIE_SECURE) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECURE'],
          message:
            'APP_MODE=local requires COOKIE_SECURE=false; local mode is served over plain HTTP',
        })
      }
    }
    if (value.NODE_ENV === 'production' && !value.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message:
          'COOKIE_SECURE must be true when NODE_ENV=production; session cookies must not be sent over plain HTTP',
      })
    }
    try {
      parseBangumiOAuthConfig(value)
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BANGUMI_OAUTH'],
        message: error instanceof Error ? error.message : 'Invalid Bangumi OAuth configuration',
      })
    }
  })

export type AppEnv = z.infer<typeof EnvSchema>
export type AppMode = AppEnv['APP_MODE']

export function parseEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  return EnvSchema.parse(source)
}

export const env: AppEnv = parseEnv(process.env)
