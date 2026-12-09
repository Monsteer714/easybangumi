import { z } from 'zod'
import type { SystemStatus } from '../../src/observability/observability.service'
import { QueueSnapshotSchema, WorkerHeartbeatSchema, responseSchema } from './common'

export const SystemStatusSchema = responseSchema<SystemStatus>()(
  z.object({
    time: z.string(),
    uptimeSec: z.number().int(),
    memoryRssBytes: z.number(),
    nodeVersion: z.string(),
    database: z.object({ ok: z.boolean(), latencyMs: z.number() }),
    redis: z.object({ ok: z.boolean(), latencyMs: z.number() }),
    worker: z.object({
      online: z.boolean(),
      ageMs: z.number().nullable(),
      heartbeat: WorkerHeartbeatSchema.nullable(),
    }),
    queues: QueueSnapshotSchema,
    tasks: z.object({
      total: z.number().int(),
      byState: z.object({
        QUEUED: z.number().int(),
        SCRAPING: z.number().int(),
        DOWNLOADING: z.number().int(),
        IDENTIFYING: z.number().int(),
        TRANSCODING: z.number().int(),
        SEEDING: z.number().int(),
        READY: z.number().int(),
        FAILED: z.number().int(),
        NEEDS_REVIEW: z.number().int(),
      }),
      stalledDownloads: z.number().int(),
      timedOut: z.number().int(),
    }),
  }),
)

export const observabilitySchemas = {
  SystemStatus: SystemStatusSchema,
} as const
