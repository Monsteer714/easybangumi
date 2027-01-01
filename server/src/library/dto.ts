import { LibraryStatus, type AnimeStatus } from '@prisma/client'
import { z } from 'zod'

const libraryStatusSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.toUpperCase() : value),
  z.nativeEnum(LibraryStatus, {
    errorMap: () => ({ message: 'status must be WATCHING, WISH, or DONE' }),
  }),
)

const optionalLibraryStatusSchema = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  libraryStatusSchema.optional(),
)

export const libraryListQuerySchema = z.object({
  status: optionalLibraryStatusSchema,
})

export const upsertLibraryEntrySchema = z.object({
  status: libraryStatusSchema,
})

const clientUpdatedAtSchema = z.preprocess(
  (value) => (typeof value === 'string' || typeof value === 'number' ? new Date(value) : value),
  z.date(),
)

export const updateProgressSchema = z.object({
  positionSec: z.number().finite(),
  durationSec: z.number().finite().positive().max(86_400),
  completed: z.boolean().optional(),
  clientUpdatedAt: clientUpdatedAtSchema.optional(),
})

export const progressHistoryQuerySchema = z.object({
  q: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined),
    z.string().max(100).optional(),
  ),
  cursor: z.preprocess(
    (value) => (typeof value === 'string' && value.length > 0 ? value : undefined),
    z.string().max(512).optional(),
  ),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

const idSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid id')

export const animeIdParamsSchema = z.object({ animeId: idSchema })
export const episodeIdParamsSchema = z.object({ episodeId: idSchema })

export type LibraryListQuery = z.infer<typeof libraryListQuerySchema>
export type UpsertLibraryEntryInput = z.infer<typeof upsertLibraryEntrySchema>
export type UpdateProgressInput = z.infer<typeof updateProgressSchema>
export type ProgressHistoryQuery = z.infer<typeof progressHistoryQuerySchema>
export type AnimeIdParams = z.infer<typeof animeIdParamsSchema>
export type EpisodeIdParams = z.infer<typeof episodeIdParamsSchema>

export interface AnimeSummary {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  year: number | null
  season: string | null
  status: AnimeStatus
  totalEpisodes: number | null
  airedEpisodes: number
  rating: number | null
  genres: string[]
}

export interface EpisodeSummary {
  id: string
  animeId: string
  number: number
  title: string | null
  titleJa: string | null
  durationSec: number | null
}

export interface ProgressView {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: Date
  episode: EpisodeSummary
}

export interface LibraryEntryView {
  animeId: string
  status: LibraryStatus
  addedAt: Date
  updatedAt: Date
  anime: AnimeSummary
  latestProgress: ProgressView | null
}

export type ContinueWatchingItem = ProgressView & { anime: AnimeSummary }

export interface ProgressHistoryAnime {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  bannerCoverPath: string | null
}

export type ProgressHistoryItem = ProgressView & { anime: ProgressHistoryAnime }

export interface ProgressHistoryPage {
  items: ProgressHistoryItem[]
  nextCursor: string | null
}

export interface SavedLibraryEntry {
  animeId: string
  status: LibraryStatus
  addedAt: Date
  updatedAt: Date
}

export interface SavedProgress {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: Date
}

export interface LibraryStats {
  statusCounts: Record<LibraryStatus, number>
  episodesWatched: number
  minutesWatched: number
  hoursWatched: number
}

export interface DeleteLibraryEntryResult {
  deleted: boolean
}
