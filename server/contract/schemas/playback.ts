import { z } from 'zod'
import type {
  PlaybackAnimeView,
  PlaybackEpisodeView,
  PlaybackMediaSourceView,
  PlaybackProgressView,
  PlaybackReadyResponse,
  PlaybackResponse,
  SubtitleTrackView,
} from '../../src/playback/dto'
import { AnimeStatusSchema, MediaStateSchema, isoDate, responseSchema } from './common'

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

export const PlaybackProgressSchema = responseSchema<PlaybackProgressView>()(
  z.object({
    positionSec: z.number().int(),
    durationSec: z.number().int(),
    completed: z.boolean(),
    updatedAt: isoDate,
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
    progress: PlaybackProgressSchema.nullable(),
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

export const playbackSchemas = {
  PlaybackEpisode: PlaybackEpisodeSchema,
  PlaybackAnime: PlaybackAnimeSchema,
  SubtitleTrack: SubtitleTrackSchema,
  PlaybackMediaSource: PlaybackMediaSourceSchema,
  PlaybackProgress: PlaybackProgressSchema,
  PlaybackReady: PlaybackReadySchema,
  PlaybackProcessing: PlaybackProcessingSchema,
  PlaybackFailed: PlaybackFailedSchema,
  PlaybackResponse: PlaybackResponseSchema,
} as const
