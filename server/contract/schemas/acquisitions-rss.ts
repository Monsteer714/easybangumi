import { z } from 'zod'
import type {
  AcquisitionStats,
  RssItemBindResult,
  RssItemListResult,
  RssSyncEnqueueResult,
} from '../../src/acquisitions/acquisitions.service'
import type { RssSyncFeedResult, RssSyncSummary } from '../../src/acquisitions/rss.service'
import type { RssSyncJobInfo } from '../../src/jobs/contracts'
import { DownloadTaskSchema } from './acquisitions-tasks'
import {
  RssFeedKindSchema,
  RssItemStateSchema,
  TaskStateSchema,
  isoDate,
  responseSchema,
} from './common'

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

export const acquisitionRssSchemas = {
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
} as const
