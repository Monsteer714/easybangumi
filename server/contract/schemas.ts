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
import type { CatalogImportResult, CatalogSearchResult } from '../src/catalog/catalog-import.service'
import type {
  AnimeDetail,
  AnimeListResult,
  AnimeSummary,
  CalendarDay,
  EpisodeMediaSummary,
  EpisodeSummary,
} from '../src/catalog/catalog.service'
import type { AuthUser } from '../src/common/auth-user'
import type { WorkerHeartbeat } from '../src/common/worker-heartbeat'
import type { CreatedInvite, RevokeSessionResult, SessionSummary } from '../src/auth/auth.service'
import type { QueueCounts, QueueSnapshot } from '../src/jobs/jobs.service'
import type {
  AnimeSummary as LibraryAnimeSummary,
  ContinueWatchingItem,
  DeleteLibraryEntryResult,
  EpisodeSummary as LibraryEpisodeSummary,
  LibraryEntryView,
  LibraryStats,
  ProgressView,
  SavedLibraryEntry,
  SavedProgress,
} from '../src/library/dto'
import type {
  PlaybackAnimeView,
  PlaybackEpisodeView,
  PlaybackMediaSourceView,
  PlaybackReadyResponse,
  PlaybackResponse,
  SubtitleTrackView,
} from '../src/playback/dto'
import type { SystemStatus } from '../src/observability/observability.service'
import type {
  AcquisitionStats,
  DeleteResult,
  RssItemBindResult,
  RssItemListResult,
  RssSyncEnqueueResult,
  TaskItem,
  TaskListResult,
  TaskPauseResult,
} from '../src/acquisitions/acquisitions.service'
import type { RssSyncFeedResult, RssSyncSummary } from '../src/acquisitions/rss.service'
import type { RssSyncJobInfo } from '../src/jobs/contracts'
import type {
  RoomAnimeSummary,
  RoomEpisodeSummary,
  RoomMemberView,
  RoomMessageView,
  RoomPlaybackState,
  RoomSnapshot,
  RoomSummary,
  RoomUserSummary,
} from '../src/rooms/rooms.service'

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

const isoDate = z.string().datetime({ offset: true })

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Common
// ---------------------------------------------------------------------------

export const AuthUserSchema = responseSchema<AuthUser>()(
  z.object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    role: RoleSchema,
  }),
)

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

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

const JsonValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.unknown()),
]) as unknown as z.ZodType<import('@prisma/client').Prisma.JsonValue>

export const CatalogEpisodeMediaSchema = responseSchema<EpisodeMediaSummary>()(
  z.object({
    state: MediaStateSchema,
    hlsPath: z.string().nullable(),
    directPath: z.string().nullable(),
    subtitleTracks: JsonValueSchema.nullable(),
  }),
)

export const CatalogEpisodeSchema = responseSchema<EpisodeSummary>()(
  z.object({
    id: z.string(),
    number: z.number(),
    sort: z.number().int().nullable(),
    title: z.string().nullable(),
    titleJa: z.string().nullable(),
    airDate: isoDate.nullable(),
    durationSec: z.number().int().nullable(),
    mediaSource: CatalogEpisodeMediaSchema.nullable(),
  }),
)

export const CatalogAnimeSchema = responseSchema<AnimeSummary>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    titleRomaji: z.string().nullable(),
    coverPath: z.string().nullable(),
    year: z.number().int().nullable(),
    season: z.string().nullable(),
    status: AnimeStatusSchema,
    weekday: z.number().int().nullable(),
    airTime: z.string().nullable(),
    totalEpisodes: z.number().int().nullable(),
    airedEpisodes: z.number().int(),
    studio: z.string().nullable(),
    source: z.string().nullable(),
    rating: z.number().nullable(),
    rank: z.number().int().nullable(),
    votes: z.number().int().nullable(),
    tags: JsonValueSchema.nullable(),
    genres: z.array(z.string()),
    episodeCount: z.number().int(),
  }),
)

export const CatalogAnimeDetailSchema = responseSchema<AnimeDetail>()(
  CatalogAnimeSchema.extend({
    synopsis: z.string().nullable(),
    mediaReadyCount: z.number().int(),
    episodes: z.array(CatalogEpisodeSchema),
  }),
)

export const CatalogAnimeListSchema = responseSchema<AnimeListResult>()(
  z.object({
    items: z.array(CatalogAnimeSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  }),
)

export const CalendarDaySchema = responseSchema<CalendarDay>()(
  z.object({
    weekday: z.number().int(),
    items: z.array(CatalogAnimeSchema),
  }),
)

export const BangumiSearchQuerySchema = z.object({
  q: z.string(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
})

export const BangumiSearchItemSchema = responseSchema<CatalogSearchResult>()(
  z.object({
    bangumiId: z.number().int(),
    name: z.string(),
    nameCn: z.string().nullable(),
    year: z.number().int().nullable(),
    episodes: z.number().int().nullable(),
    image: z.string().nullable(),
    rating: z.number().nullable(),
    imported: z.boolean(),
    animeId: z.string().nullable(),
    slug: z.string().nullable(),
  }),
)

export const BangumiSearchResultSchema = z.object({
  items: z.array(BangumiSearchItemSchema),
})

export const BangumiImportInputSchema = z.object({
  bangumiId: z.number().int().positive(),
})

export const CatalogImportResultSchema = responseSchema<CatalogImportResult>()(
  z.object({
    created: z.boolean(),
    anime: z.object({
      id: z.string(),
      slug: z.string(),
      titleCn: z.string(),
      titleJa: z.string(),
      year: z.number().int().nullable(),
      status: AnimeStatusSchema,
      totalEpisodes: z.number().int().nullable(),
      coverPath: z.string().nullable(),
    }),
    episodeCount: z.number().int(),
    coverDownloaded: z.boolean(),
  }),
)

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export const LibraryAnimeSchema = responseSchema<LibraryAnimeSummary>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    titleRomaji: z.string().nullable(),
    coverPath: z.string().nullable(),
    year: z.number().int().nullable(),
    season: z.string().nullable(),
    status: AnimeStatusSchema,
    totalEpisodes: z.number().int().nullable(),
    airedEpisodes: z.number().int(),
    rating: z.number().nullable(),
    genres: z.array(z.string()),
  }),
)

export const LibraryEpisodeSchema = responseSchema<LibraryEpisodeSummary>()(
  z.object({
    id: z.string(),
    animeId: z.string(),
    number: z.number(),
    title: z.string().nullable(),
    titleJa: z.string().nullable(),
    durationSec: z.number().int().nullable(),
  }),
)

export const ProgressViewSchema = responseSchema<ProgressView>()(
  z.object({
    episodeId: z.string(),
    positionSec: z.number().int(),
    durationSec: z.number().int(),
    completed: z.boolean(),
    updatedAt: isoDate,
    episode: LibraryEpisodeSchema,
  }),
)

export const LibraryEntrySchema = responseSchema<LibraryEntryView>()(
  z.object({
    animeId: z.string(),
    status: LibraryStatusSchema,
    addedAt: isoDate,
    updatedAt: isoDate,
    anime: LibraryAnimeSchema,
    latestProgress: ProgressViewSchema.nullable(),
  }),
)

export const ContinueWatchingItemSchema = responseSchema<ContinueWatchingItem>()(
  ProgressViewSchema.extend({
    anime: LibraryAnimeSchema,
  }),
)

export const LibraryStatsSchema = responseSchema<LibraryStats>()(
  z.object({
    statusCounts: z.object({
      WATCHING: z.number().int(),
      WISH: z.number().int(),
      DONE: z.number().int(),
    }),
    episodesWatched: z.number().int(),
    minutesWatched: z.number().int(),
    hoursWatched: z.number().int(),
  }),
)

export const SavedLibraryEntrySchema = responseSchema<SavedLibraryEntry>()(
  z.object({
    animeId: z.string(),
    status: LibraryStatusSchema,
    addedAt: isoDate,
    updatedAt: isoDate,
  }),
)

export const SavedProgressSchema = responseSchema<SavedProgress>()(
  z.object({
    episodeId: z.string(),
    positionSec: z.number().int(),
    durationSec: z.number().int(),
    completed: z.boolean(),
    updatedAt: isoDate,
  }),
)

export const DeleteLibraryEntryResultSchema = responseSchema<DeleteLibraryEntryResult>()(
  z.object({
    deleted: z.boolean(),
  }),
)

export const UpsertLibraryEntryInputSchema = z.object({
  status: LibraryStatusSchema,
})

export const UpdateProgressInputSchema = z.object({
  positionSec: z.number(),
  durationSec: z.number().positive(),
  completed: z.boolean().optional(),
  clientUpdatedAt: z.string().optional(),
})

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------

export const PlaybackEpisodeSchema = responseSchema<PlaybackEpisodeView>()(
  z.object({
    id: z.string(),
    number: z.number(),
    title: z.string().nullable(),
    titleJa: z.string().nullable(),
    airDate: isoDate.nullable(),
    durationSec: z.number().int().nullable(),
  }),
)

export const PlaybackAnimeSchema = responseSchema<PlaybackAnimeView>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    titleRomaji: z.string().nullable(),
    coverPath: z.string().nullable(),
    year: z.number().int().nullable(),
    season: z.string().nullable(),
    status: AnimeStatusSchema,
    totalEpisodes: z.number().int().nullable(),
    airedEpisodes: z.number().int(),
  }),
)

export const SubtitleTrackSchema = responseSchema<SubtitleTrackView>()(
  z.object({
    src: z.string(),
    label: z.string().optional(),
    language: z.string().optional(),
    lang: z.string().optional(),
    default: z.boolean().optional(),
    forced: z.boolean().optional(),
    kind: z.string().optional(),
    source: z.enum(['internal', 'external']).optional(),
    format: z.string().optional(),
  }),
)

export const PlaybackMediaSourceSchema = responseSchema<PlaybackMediaSourceView>()(
  z.object({
    id: z.string(),
    state: MediaStateSchema,
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    bitrateKbps: z.number().int().nullable(),
    posterUrl: z.string().nullable(),
  }),
)

export const PlaybackReadySchema = responseSchema<PlaybackReadyResponse>()(
  z.object({
    ready: z.literal(true),
    episode: PlaybackEpisodeSchema,
    anime: PlaybackAnimeSchema,
    mediaSource: PlaybackMediaSourceSchema,
    hlsUrl: z.string().nullable(),
    directUrl: z.string().nullable(),
    subtitles: z.array(SubtitleTrackSchema),
    trickplayUrl: z.string().nullable(),
    durationSec: z.number().nullable(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
  }),
)

export const PlaybackProcessingSchema = z.object({
  ready: z.literal(false),
  reason: z.literal('processing'),
})

export const PlaybackFailedSchema = z.object({
  ready: z.literal(false),
  reason: z.literal('failed'),
  error: z.string().nullable(),
})

export const PlaybackResponseSchema = responseSchema<PlaybackResponse>()(
  z.union([PlaybackReadySchema, PlaybackProcessingSchema, PlaybackFailedSchema]),
)

// ---------------------------------------------------------------------------
// Observability
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Acquisitions · tasks
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Acquisitions · RSS
// ---------------------------------------------------------------------------

export const RssFeedSchema = responseSchema<import('@prisma/client').RssFeed>()(
  z.object({
    id: z.string(),
    name: z.string(),
    url: z.string(),
    kind: RssFeedKindSchema,
    animeId: z.string().nullable(),
    autoImport: z.boolean(),
    episodeOffset: z.number().int(),
    active: z.boolean(),
    lastSyncAt: isoDate.nullable(),
    lastError: z.string().nullable(),
    createdAt: isoDate,
    updatedAt: isoDate,
  }),
)

export const CreateFeedInputSchema = z.object({
  name: z.string(),
  url: z.string(),
  kind: RssFeedKindSchema.optional(),
  animeId: z.string().optional(),
  autoImport: z.boolean().optional(),
  episodeOffset: z.number().int().optional(),
})

export const UpdateFeedInputSchema = z.object({
  name: z.string().optional(),
  url: z.string().optional(),
  active: z.boolean().optional(),
  kind: RssFeedKindSchema.optional(),
  animeId: z.string().nullable().optional(),
  autoImport: z.boolean().optional(),
  episodeOffset: z.number().int().optional(),
})

export const SyncFeedsInputSchema = z.object({
  feedId: z.string().optional(),
  limit: z.number().int().optional(),
})

export const RssSyncFeedResultSchema = responseSchema<RssSyncFeedResult>()(
  z.object({
    feedId: z.string(),
    feedName: z.string(),
    created: z.number().int(),
    skipped: z.number().int(),
    review: z.number().int(),
    failed: z.number().int(),
    error: z.string().optional(),
  }),
)

export const RssSyncSummarySchema = responseSchema<RssSyncSummary>()(
  z.object({
    feeds: z.array(RssSyncFeedResultSchema),
    created: z.number().int(),
    skipped: z.number().int(),
    review: z.number().int(),
    failed: z.number().int(),
  }),
)

export const RssSyncJobSchema = responseSchema<RssSyncJobInfo>()(
  z.object({
    id: z.string(),
    state: z.string(),
    result: RssSyncSummarySchema.optional(),
    error: z.string().optional(),
  }),
)

export const RssSyncEnqueueResultSchema = responseSchema<RssSyncEnqueueResult>()(
  z.object({
    jobId: z.string(),
    status: z.enum(['queued', 'existing']),
  }),
)

export const RssItemListEntrySchema = responseSchema<RssItemListResult['items'][number]>()(
  z.object({
    id: z.string(),
    feedId: z.string(),
    feedName: z.string(),
    title: z.string(),
    parsedTitle: z.string().nullable(),
    season: z.number().int().nullable(),
    episode: z.number().nullable(),
    state: RssItemStateSchema,
    error: z.string().nullable(),
    matchConfidence: z.number().nullable(),
    animeId: z.string().nullable(),
    animeTitle: z.string().nullable(),
    animeSlug: z.string().nullable(),
    taskId: z.string().nullable(),
    taskState: TaskStateSchema.nullable(),
    createdAt: isoDate,
    updatedAt: isoDate,
  }),
)

export const RssItemListSchema = responseSchema<RssItemListResult>()(
  z.object({
    items: z.array(RssItemListEntrySchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    totalPages: z.number().int(),
  }),
)

export const RssItemDetailSchema = responseSchema<import('@prisma/client').RssItem>()(
  z.object({
    id: z.string(),
    feedId: z.string(),
    guid: z.string().nullable(),
    enclosureUrl: z.string(),
    title: z.string(),
    pubDate: isoDate.nullable(),
    parsedTitle: z.string().nullable(),
    season: z.number().int().nullable(),
    episode: z.number().nullable(),
    group: z.string().nullable(),
    resolution: z.string().nullable(),
    subtitle: z.string().nullable(),
    animeId: z.string().nullable(),
    episodeId: z.string().nullable(),
    taskId: z.string().nullable(),
    state: RssItemStateSchema,
    matchConfidence: z.number().nullable(),
    error: z.string().nullable(),
    createdAt: isoDate,
    updatedAt: isoDate,
  }),
)

export const RssItemBindResultSchema = responseSchema<RssItemBindResult>()(
  z.object({
    item: RssItemDetailSchema,
    task: DownloadTaskSchema,
  }),
)

export const BindRssItemInputSchema = z.object({
  animeId: z.string(),
  episodeNumber: z.number().positive().optional(),
  rememberOffset: z.boolean().optional(),
})

export const RssItemListQuerySchema = z.object({
  state: RssItemStateSchema.optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
})

export const AcquisitionStatsSchema = responseSchema<AcquisitionStats>()(
  z.object({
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
    feeds: z.object({
      total: z.number().int(),
      active: z.number().int(),
    }),
  }),
)

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

export const RoomUserSchema = responseSchema<RoomUserSummary>()(
  z.object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
  }),
)

export const RoomAnimeSchema = responseSchema<RoomAnimeSummary>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    coverPath: z.string().nullable(),
    year: z.number().int().nullable(),
    totalEpisodes: z.number().int().nullable(),
  }),
)

export const RoomEpisodeSchema = responseSchema<RoomEpisodeSummary>()(
  z.object({
    id: z.string(),
    number: z.number(),
    title: z.string().nullable(),
    titleJa: z.string().nullable(),
    durationSec: z.number().int().nullable(),
    anime: RoomAnimeSchema,
  }),
)

export const RoomSummarySchema = responseSchema<RoomSummary>()(
  z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    hostId: z.string(),
    episodeId: z.string(),
    status: RoomStatusSchema,
    currentTime: z.number(),
    playing: z.boolean(),
    version: z.number().int(),
    createdAt: isoDate,
    updatedAt: isoDate,
    host: RoomUserSchema,
    episode: RoomEpisodeSchema,
    memberCount: z.number().int(),
  }),
)

export const RoomPlaybackStateSchema = responseSchema<RoomPlaybackState>()(
  z.object({
    roomId: z.string(),
    episodeId: z.string(),
    hostId: z.string(),
    currentTime: z.number(),
    playing: z.boolean(),
    version: z.number().int(),
    updatedAt: z.number(),
    status: z.enum(['playing', 'paused', 'buffering']),
  }),
)

export const RoomMemberSchema = responseSchema<RoomMemberView>()(
  z.object({
    userId: z.string(),
    role: RoomRoleSchema,
    joinedAt: isoDate,
    lastSeenAt: isoDate,
    user: RoomUserSchema,
  }),
)

export const RoomSnapshotSchema = responseSchema<RoomSnapshot>()(
  z.object({
    state: RoomPlaybackStateSchema,
    serverNow: z.number(),
    members: z.array(RoomMemberSchema),
    room: RoomSummarySchema,
  }),
)

export const RoomMessageSchema = responseSchema<RoomMessageView>()(
  z.object({
    id: z.string(),
    roomId: z.string(),
    userId: z.string(),
    senderId: z.string(),
    body: z.string(),
    createdAt: isoDate,
    user: RoomUserSchema,
  }),
)

export const RoomLeaveResultSchema = z.object({
  roomId: z.string(),
  userId: z.string(),
  left: z.literal(true),
})

export const CreateRoomInputSchema = z.object({
  episodeId: z.string(),
  name: z.string().optional(),
})

export const AddMessageInputSchema = z.object({
  body: z.string(),
})

export const ListMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('easybangumi-api'),
  time: z.string(),
})

export const schemaRegistry = {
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
  AuthUser: AuthUserSchema,
  OkResponse: OkResponseSchema,
  ErrorResponse: ErrorResponseSchema,
  DeleteResult: DeleteResultSchema,
  WorkerHeartbeat: WorkerHeartbeatSchema,
  QueueCounts: QueueCountsSchema,
  QueueSnapshot: QueueSnapshotSchema,
  LoginInput: LoginInputSchema,
  RegisterInput: RegisterInputSchema,
  CreateInviteInput: CreateInviteInputSchema,
  ChangePasswordInput: ChangePasswordInputSchema,
  CreatedInvite: CreatedInviteSchema,
  SessionSummary: SessionSummarySchema,
  RevokeSessionResult: RevokeSessionResultSchema,
  CatalogEpisodeMedia: CatalogEpisodeMediaSchema,
  CatalogEpisode: CatalogEpisodeSchema,
  CatalogAnime: CatalogAnimeSchema,
  CatalogAnimeDetail: CatalogAnimeDetailSchema,
  CatalogAnimeList: CatalogAnimeListSchema,
  CalendarDay: CalendarDaySchema,
  BangumiSearchQuery: BangumiSearchQuerySchema,
  BangumiSearchItem: BangumiSearchItemSchema,
  BangumiSearchResult: BangumiSearchResultSchema,
  BangumiImportInput: BangumiImportInputSchema,
  CatalogImportResult: CatalogImportResultSchema,
  LibraryAnime: LibraryAnimeSchema,
  LibraryEpisode: LibraryEpisodeSchema,
  ProgressView: ProgressViewSchema,
  LibraryEntry: LibraryEntrySchema,
  ContinueWatchingItem: ContinueWatchingItemSchema,
  LibraryStats: LibraryStatsSchema,
  SavedLibraryEntry: SavedLibraryEntrySchema,
  SavedProgress: SavedProgressSchema,
  DeleteLibraryEntryResult: DeleteLibraryEntryResultSchema,
  UpsertLibraryEntryInput: UpsertLibraryEntryInputSchema,
  UpdateProgressInput: UpdateProgressInputSchema,
  PlaybackEpisode: PlaybackEpisodeSchema,
  PlaybackAnime: PlaybackAnimeSchema,
  SubtitleTrack: SubtitleTrackSchema,
  PlaybackMediaSource: PlaybackMediaSourceSchema,
  PlaybackReady: PlaybackReadySchema,
  PlaybackProcessing: PlaybackProcessingSchema,
  PlaybackFailed: PlaybackFailedSchema,
  PlaybackResponse: PlaybackResponseSchema,
  SystemStatus: SystemStatusSchema,
  DownloadTask: DownloadTaskSchema,
  TaskItem: TaskItemSchema,
  TaskList: TaskListSchema,
  TaskPauseResult: TaskPauseResultSchema,
  CreateMagnetInput: CreateMagnetInputSchema,
  ConfirmMatchInput: ConfirmMatchInputSchema,
  TaskListQuery: TaskListQuerySchema,
  RssFeed: RssFeedSchema,
  CreateFeedInput: CreateFeedInputSchema,
  UpdateFeedInput: UpdateFeedInputSchema,
  SyncFeedsInput: SyncFeedsInputSchema,
  RssSyncFeedResult: RssSyncFeedResultSchema,
  RssSyncSummary: RssSyncSummarySchema,
  RssSyncJob: RssSyncJobSchema,
  RssSyncEnqueueResult: RssSyncEnqueueResultSchema,
  RssItemListEntry: RssItemListEntrySchema,
  RssItemList: RssItemListSchema,
  RssItemDetail: RssItemDetailSchema,
  RssItemBindResult: RssItemBindResultSchema,
  BindRssItemInput: BindRssItemInputSchema,
  RssItemListQuery: RssItemListQuerySchema,
  AcquisitionStats: AcquisitionStatsSchema,
  RoomUser: RoomUserSchema,
  RoomAnime: RoomAnimeSchema,
  RoomEpisode: RoomEpisodeSchema,
  RoomSummary: RoomSummarySchema,
  RoomPlaybackState: RoomPlaybackStateSchema,
  RoomMember: RoomMemberSchema,
  RoomSnapshot: RoomSnapshotSchema,
  RoomMessage: RoomMessageSchema,
  RoomLeaveResult: RoomLeaveResultSchema,
  CreateRoomInput: CreateRoomInputSchema,
  AddMessageInput: AddMessageInputSchema,
  ListMessagesQuery: ListMessagesQuerySchema,
  HealthResponse: HealthResponseSchema,
} as const

export type SchemaName = keyof typeof schemaRegistry
