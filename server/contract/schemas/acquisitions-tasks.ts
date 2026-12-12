import { z } from 'zod'
import type {
  DownloadSummary,
  TaskItem,
  TaskListResult,
  TaskPauseResult,
} from '../../src/acquisitions/acquisitions.service'
import { TaskMatchSourceSchema, TaskStateSchema, isoDate, responseSchema } from './common'

export const DownloadStateSchema = z.enum([
  'downloading',
  'queued',
  'stalled',
  'paused',
  'seeding',
  'checking',
  'error',
  'unknown',
])

export const DownloadSummarySchema = responseSchema<DownloadSummary>()(
  z.object({
    total: z.number().int(),
    downloading: z.number().int(),
    queued: z.number().int(),
    stalled: z.number().int(),
    paused: z.number().int(),
    seeding: z.number().int(),
    checking: z.number().int(),
    error: z.number().int(),
    unknown: z.number().int(),
    stale: z.boolean(),
  }),
)

export const DownloadTaskSchema = responseSchema<
  Omit<
    TaskItem,
    | 'paused'
    | 'downloadState'
    | 'downloadProgress'
    | 'downloadSpeedBps'
    | 'downloadEtaSec'
    | 'torrentState'
    | 'downloadStale'
  >
>()(
  z.object({
    id: z.string(),
    infohash: z.string().nullable(),
    title: z.string(),
    magnet: z.string().nullable(),
    sourceUrl: z.string().nullable(),
    animeId: z.string().nullable(),
    episodeId: z.string().nullable(),
    state: TaskStateSchema,
    progress: z.number().int(),
    speedBps: z.string().nullable(),
    etaSec: z.number().int().nullable(),
    savePath: z.string().nullable(),
    error: z.string().nullable(),
    fileName: z.string().nullable(),
    matchConfidence: z.number().nullable(),
    matchedEpisode: z.number().nullable(),
    needsReview: z.boolean(),
    matchSource: TaskMatchSourceSchema.nullable(),
    createdAt: isoDate,
    updatedAt: isoDate,
  }),
)

export const TaskItemSchema = responseSchema<TaskItem>()(
  DownloadTaskSchema.extend({
    paused: z.boolean(),
    downloadState: DownloadStateSchema.nullable(),
    downloadProgress: z.number().nullable(),
    downloadSpeedBps: z.number().int().nullable(),
    downloadEtaSec: z.number().int().nullable(),
    torrentState: z.string().nullable(),
    downloadStale: z.boolean(),
  }),
)

export const TaskListSchema = responseSchema<TaskListResult>()(
  z.object({
    items: z.array(TaskItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    totalPages: z.number().int(),
    downloads: DownloadSummarySchema,
  }),
)

export const TaskPauseResultSchema = responseSchema<TaskPauseResult>()(
  z.object({
    id: z.string(),
    paused: z.boolean(),
  }),
)

export const CreateMagnetInputSchema = z.object({
  magnet: z.string(),
  title: z.string().optional(),
})

export const ConfirmMatchInputSchema = z.object({
  animeId: z.string(),
  episodeNumber: z.number().positive(),
})

export const TaskListQuerySchema = z.object({
  state: TaskStateSchema.optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
})

export const acquisitionTaskSchemas = {
  DownloadState: DownloadStateSchema,
  DownloadSummary: DownloadSummarySchema,
  DownloadTask: DownloadTaskSchema,
  TaskItem: TaskItemSchema,
  TaskList: TaskListSchema,
  TaskPauseResult: TaskPauseResultSchema,
  CreateMagnetInput: CreateMagnetInputSchema,
  ConfirmMatchInput: ConfirmMatchInputSchema,
  TaskListQuery: TaskListQuerySchema,
} as const
