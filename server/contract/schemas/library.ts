import { z } from 'zod'
import type {
  AnimeSummary as LibraryAnimeSummary,
  ContinueWatchingItem,
  DeleteLibraryEntryResult,
  EpisodeSummary as LibraryEpisodeSummary,
  LibraryEntryView,
  LibraryStats,
  ProgressHistoryAnime,
  ProgressHistoryItem,
  ProgressHistoryPage,
  ProgressView,
  SavedLibraryEntry,
  SavedProgress,
} from '../../src/library/dto'
import { AnimeStatusSchema, LibraryStatusSchema, isoDate, responseSchema } from './common'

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

export const ProgressHistoryAnimeSchema = responseSchema<ProgressHistoryAnime>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    titleRomaji: z.string().nullable(),
    coverPath: z.string().nullable(),
    bannerCoverPath: z.string().nullable(),
  }),
)

export const ProgressHistoryItemSchema = responseSchema<ProgressHistoryItem>()(
  ProgressViewSchema.extend({
    anime: ProgressHistoryAnimeSchema,
  }),
)

export const ProgressHistoryPageSchema = responseSchema<ProgressHistoryPage>()(
  z.object({
    items: z.array(ProgressHistoryItemSchema),
    nextCursor: z.string().nullable(),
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

export const librarySchemas = {
  LibraryAnime: LibraryAnimeSchema,
  LibraryEpisode: LibraryEpisodeSchema,
  ProgressView: ProgressViewSchema,
  LibraryEntry: LibraryEntrySchema,
  ContinueWatchingItem: ContinueWatchingItemSchema,
  ProgressHistoryAnime: ProgressHistoryAnimeSchema,
  ProgressHistoryItem: ProgressHistoryItemSchema,
  ProgressHistoryPage: ProgressHistoryPageSchema,
  LibraryStats: LibraryStatsSchema,
  SavedLibraryEntry: SavedLibraryEntrySchema,
  SavedProgress: SavedProgressSchema,
  DeleteLibraryEntryResult: DeleteLibraryEntryResultSchema,
  UpsertLibraryEntryInput: UpsertLibraryEntryInputSchema,
  UpdateProgressInput: UpdateProgressInputSchema,
} as const
