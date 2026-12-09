import {
  AnimeStatus,
  LibraryStatus,
  MediaState,
  Role,
  RssFeedKind,
  RssItemState,
  RoomRole,
  RoomStatus,
  TaskMatchSource,
  TaskState,
} from '@prisma/client'
import { z } from 'zod'
import type { WorkerHeartbeat } from '../../src/common/worker-heartbeat'
import type { QueueCounts, QueueSnapshot } from '../../src/jobs/jobs.service'
import type { DeleteResult } from '../../src/acquisitions/acquisitions.service'

/**
 * Wire form of a service return type. Fastify serializes `Date` with
 * `toJSON()` and the API installs a `BigInt.prototype.toJSON` string encoder,
 * so the response schema describes strings where the service still holds
 * Date/BigInt values.
 */
export type Wire<T> = T extends Date
  ? string
  : T extends bigint
    ? string
    : T extends readonly (infer U)[]
      ? Wire<U>[]
      : T extends object
        ? { [K in keyof T]: Wire<T[K]> }
        : T

/**
 * Compile-time conformance gate: the schema's output must be assignable to the
 * serialized service type. A service field rename or type change now breaks
 * `npm run typecheck` instead of silently drifting from the OpenAPI contract.
 */
export function responseSchema<T>() {
  return <S extends z.ZodType<Wire<T>>>(schema: S): S => schema
}

export const isoDate = z.string().datetime({ offset: true })

export const RoleSchema = z.nativeEnum(Role)
export const AnimeStatusSchema = z.nativeEnum(AnimeStatus)
export const LibraryStatusSchema = z.nativeEnum(LibraryStatus)
export const MediaStateSchema = z.nativeEnum(MediaState)
export const TaskStateSchema = z.nativeEnum(TaskState)
export const TaskMatchSourceSchema = z.nativeEnum(TaskMatchSource)
export const RssFeedKindSchema = z.nativeEnum(RssFeedKind)
export const RssItemStateSchema = z.nativeEnum(RssItemState)
export const RoomStatusSchema = z.nativeEnum(RoomStatus)
export const RoomRoleSchema = z.nativeEnum(RoomRole)

export const OkResponseSchema = z.object({ ok: z.literal(true) })

export const ErrorResponseSchema = z.object({
  statusCode: z.number().int(),
  message: z.union([z.string(), z.array(z.string())]),
  error: z.string().optional(),
})

export const DeleteResultSchema = responseSchema<DeleteResult>()(
  z.object({
    id: z.string(),
    deleted: z.literal(true),
  }),
)

export const WorkerHeartbeatSchema = responseSchema<WorkerHeartbeat>()(
  z.object({
    pid: z.number().int(),
    startedAt: z.string(),
    updatedAt: z.string(),
    queues: z.array(z.string()),
    jobsCompleted: z.number().int(),
    jobsFailed: z.number().int(),
  }),
)

export const QueueCountsSchema = responseSchema<QueueCounts>()(
  z.object({
    wait: z.number().int(),
    active: z.number().int(),
    completed: z.number().int(),
    failed: z.number().int(),
    delayed: z.number().int(),
    paused: z.number().int(),
  }),
)

export const QueueSnapshotSchema = responseSchema<QueueSnapshot>()(
  z.object({
    acquisition: QueueCountsSchema,
    transcode: QueueCountsSchema,
    maintenance: QueueCountsSchema,
  }),
)

export const commonSchemas = {
  Role: RoleSchema,
  AnimeStatus: AnimeStatusSchema,
  LibraryStatus: LibraryStatusSchema,
  MediaState: MediaStateSchema,
  TaskState: TaskStateSchema,
  TaskMatchSource: TaskMatchSourceSchema,
  RssFeedKind: RssFeedKindSchema,
  RssItemState: RssItemStateSchema,
  RoomStatus: RoomStatusSchema,
  RoomRole: RoomRoleSchema,
  OkResponse: OkResponseSchema,
  ErrorResponse: ErrorResponseSchema,
  DeleteResult: DeleteResultSchema,
  WorkerHeartbeat: WorkerHeartbeatSchema,
  QueueCounts: QueueCountsSchema,
  QueueSnapshot: QueueSnapshotSchema,
} as const
