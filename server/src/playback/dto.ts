import type { AnimeStatus, MediaState } from '@prisma/client'
import { z } from 'zod'

export const playbackEpisodeParamsSchema = z.object({
  episodeId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid episode id'),
})

export const playbackAnimeEpisodeParamsSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'Invalid anime slug'),
  number: z.coerce.number().finite().positive().max(100_000),
})

export type PlaybackEpisodeParams = z.infer<typeof playbackEpisodeParamsSchema>
export type PlaybackAnimeEpisodeParams = z.infer<typeof playbackAnimeEpisodeParamsSchema>

export interface PlaybackEpisodeView {
  id: string
  number: number
  title: string | null
  titleJa: string | null
  airDate: Date | null
  durationSec: number | null
}

export interface PlaybackAnimeView {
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
}

export interface SubtitleTrackView {
  src: string
  label?: string
  language?: string
  lang?: string
  default?: boolean
  forced?: boolean
  kind?: string
  source?: 'internal' | 'external'
  format?: string
}

export interface PlaybackMediaSourceView {
  id: string
  state: MediaState
  width: number | null
  height: number | null
  bitrateKbps: number | null
  posterUrl: string | null
}

export interface PlaybackProgressView {
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: Date
}

export interface PlaybackReadyResponse {
  ready: true
  episode: PlaybackEpisodeView
  anime: PlaybackAnimeView
  mediaSource: PlaybackMediaSourceView
  hlsUrl: string | null
  directUrl: string | null
  subtitles: SubtitleTrackView[]
  trickplayUrl: string | null
  durationSec: number | null
  width: number | null
  height: number | null
  progress: PlaybackProgressView | null
}

export interface PlaybackProcessingResponse {
  ready: false
  reason: 'processing'
}

export interface PlaybackFailedResponse {
  ready: false
  reason: 'failed'
  error: string | null
}

export type PlaybackResponse =
  PlaybackReadyResponse | PlaybackProcessingResponse | PlaybackFailedResponse
