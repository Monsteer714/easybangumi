import { z } from 'zod'
import type {
  TaskItem,
  TaskListResult,
  TaskPauseResult,
} from '../../src/acquisitions/acquisitions.service'
import { TaskMatchSourceSchema, TaskStateSchema, isoDate, responseSchema } from './common'

export const DownloadTaskSchema = responseSchema<
  Omit<TaskItem, 'paused'>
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
  }),
)

export const TaskListSchema = responseSchema<TaskListResult>()(
  z.object({
    items: z.array(TaskItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    totalPages: z.number().int(),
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
  DownloadTask: DownloadTaskSchema,
  TaskItem: TaskItemSchema,
  TaskList: TaskListSchema,
  TaskPauseResult: TaskPauseResultSchema,
  CreateMagnetInput: CreateMagnetInputSchema,
  ConfirmMatchInput: ConfirmMatchInputSchema,
  TaskListQuery: TaskListQuerySchema,
} as const
