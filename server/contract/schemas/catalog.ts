import { z } from 'zod'
import type {
  AnimeDetail,
  AnimeListResult,
  AnimeSummary,
  AnimeUpdateAnime,
  AnimeUpdateEpisode,
  AnimeUpdateItem,
  AnimeUpdatesPage,
  CalendarDay,
  EpisodeMediaSummary,
  EpisodeSummary,
} from '../../src/catalog/catalog.service'
import { AnimeStatusSchema, MediaStateSchema, isoDate, responseSchema } from './common'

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
    bannerCoverPath: z.string().nullable(),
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

export const AnimeUpdateAnimeSchema = responseSchema<AnimeUpdateAnime>()(
  z.object({
    id: z.string(),
    slug: z.string(),
    titleCn: z.string(),
    titleJa: z.string(),
    titleRomaji: z.string().nullable(),
    coverPath: z.string().nullable(),
    bannerCoverPath: z.string().nullable(),
    year: z.number().int().nullable(),
    season: z.string().nullable(),
    totalEpisodes: z.number().int().nullable(),
    airedEpisodes: z.number().int(),
  }),
)

export const AnimeUpdateEpisodeSchema = responseSchema<AnimeUpdateEpisode>()(
  z.object({
    id: z.string(),
    animeId: z.string(),
    number: z.number(),
    title: z.string().nullable(),
    titleJa: z.string().nullable(),
    durationSec: z.number().int().nullable(),
  }),
)

export const AnimeUpdateItemSchema = responseSchema<AnimeUpdateItem>()(
  z.object({
    anime: AnimeUpdateAnimeSchema,
    episode: AnimeUpdateEpisodeSchema,
    day: z.string(),
    readyAt: isoDate,
  }),
)

export const AnimeUpdatesPageSchema = responseSchema<AnimeUpdatesPage>()(
  z.object({
    items: z.array(AnimeUpdateItemSchema),
    nextCursor: z.string().nullable(),
  }),
)

export const catalogSchemas = {
  CatalogEpisodeMedia: CatalogEpisodeMediaSchema,
  CatalogEpisode: CatalogEpisodeSchema,
  CatalogAnime: CatalogAnimeSchema,
  CatalogAnimeDetail: CatalogAnimeDetailSchema,
  CatalogAnimeList: CatalogAnimeListSchema,
  CalendarDay: CalendarDaySchema,
  AnimeUpdateAnime: AnimeUpdateAnimeSchema,
  AnimeUpdateEpisode: AnimeUpdateEpisodeSchema,
  AnimeUpdateItem: AnimeUpdateItemSchema,
  AnimeUpdatesPage: AnimeUpdatesPageSchema,
} as const
