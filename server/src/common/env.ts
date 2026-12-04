import 'dotenv/config'
import { z } from 'zod'

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://easybangumi:easybangumi@127.0.0.1:5432/easybangumi?schema=public'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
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
  QBITTORRENT_URL: z.string().default('http://127.0.0.1:8080'),
  QBITTORRENT_USERNAME: z.string().default('admin'),
  QBITTORRENT_PASSWORD: z.string().default(''),
  QBITTORRENT_CATEGORY: z.string().default('easybangumi'),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),
  TRANSCODE_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
})

export type AppEnv = z.infer<typeof EnvSchema>

export const env: AppEnv = EnvSchema.parse(process.env)
