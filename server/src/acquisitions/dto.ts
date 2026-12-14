import { RssFeedKind, RssItemState, TaskState } from '@prisma/client'
import { z } from 'zod'

import { RSS_SYNC_JOB_ID_PATTERN } from '../jobs/contracts'

function emptyToUndefined(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value
}

const taskStateQuery = z.preprocess(
  emptyToUndefined,
  z.nativeEnum(TaskState, {
    errorMap: () => ({ message: 'state must be a valid task state' }),
  }).optional(),
)

const pageQuery = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).default(1),
)

const pageSizeQuery = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(100).default(20),
)

const feedUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  }, 'Feed URL must use http or https')

export const CreateMagnetSchema = z.object({
  magnet: z.string().trim().min(1).max(4096),
  title: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).max(300).optional(),
  ),
})

export type CreateMagnetInput = z.infer<typeof CreateMagnetSchema>

export const TaskListQuerySchema = z.object({
  state: taskStateQuery,
  page: pageQuery,
  pageSize: pageSizeQuery,
})

export type TaskListQuery = z.infer<typeof TaskListQuerySchema>

export const ConfirmMatchSchema = z.object({
  animeId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid anime id'),
  episodeNumber: z.coerce.number().finite().positive().max(100_000),
})

export type ConfirmMatchInput = z.infer<typeof ConfirmMatchSchema>

export const CreateFeedSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: feedUrlSchema,
  kind: z.nativeEnum(RssFeedKind).default(RssFeedKind.AGGREGATE),
  animeId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid anime id')
    .optional(),
  autoImport: z.boolean().default(true),
  episodeOffset: z.coerce.number().int().min(-100).max(100).default(0),
})

export type CreateFeedInput = z.infer<typeof CreateFeedSchema>

export const UpdateFeedSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    url: feedUrlSchema.optional(),
    active: z.boolean().optional(),
    kind: z.nativeEnum(RssFeedKind).optional(),
    animeId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid anime id')
      .nullable()
      .optional(),
    autoImport: z.boolean().optional(),
    episodeOffset: z.coerce.number().int().min(-100).max(100).optional(),
  })
  .refine(
    (value) => Object.values(value).some((entry) => entry !== undefined),
    { message: 'At least one field must be provided' },
  )

export type UpdateFeedInput = z.infer<typeof UpdateFeedSchema>

export const SyncFeedsSchema = z.preprocess(
  (value) => value ?? {},
  z.object({
    feedId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid feed id')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
)

export type SyncFeedsInput = z.infer<typeof SyncFeedsSchema>

export const RssSyncJobIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .regex(RSS_SYNC_JOB_ID_PATTERN, 'Invalid RSS sync job id'),
})

export type RssSyncJobIdParams = z.infer<typeof RssSyncJobIdParamsSchema>

export const RssItemListQuerySchema = z.object({
  state: z.preprocess(
    emptyToUndefined,
    z.nativeEnum(RssItemState, {
      errorMap: () => ({ message: 'state must be a valid RSS item state' }),
    }).optional(),
  ),
  page: pageQuery,
  pageSize: pageSizeQuery,
})

export type RssItemListQuery = z.infer<typeof RssItemListQuerySchema>

export const RssItemIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid RSS item id'),
})

export type RssItemIdParams = z.infer<typeof RssItemIdParamsSchema>

export const BindRssItemSchema = z.object({
  animeId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid anime id'),
  episodeNumber: z.coerce.number().finite().positive().max(100_000).optional(),
  rememberOffset: z.boolean().optional(),
})

export type BindRssItemInput = z.infer<typeof BindRssItemSchema>

export const TaskIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid task id'),
})

export type TaskIdParams = z.infer<typeof TaskIdParamsSchema>

const batchTaskIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid task id')

export const BatchTasksSchema = z.object({
  action: z.enum(['pause', 'resume', 'start', 'retry', 'delete']),
  ids: z
    .array(batchTaskIdSchema)
    .min(1)
    .max(100)
    .transform((ids) => [...new Set(ids)]),
})

export type BatchTasksInput = z.infer<typeof BatchTasksSchema>

export const FeedIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid feed id'),
})

export type FeedIdParams = z.infer<typeof FeedIdParamsSchema>
