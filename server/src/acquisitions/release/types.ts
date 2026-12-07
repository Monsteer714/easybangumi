export type MediaType =
  | 'episode'
  | 'movie'
  | 'ova'
  | 'oad'
  | 'special'
  | 'pv'
  | 'opening'
  | 'ending'
  | 'unknown'

export type ReleaseKind = 'single' | 'range' | 'batch' | 'collection'

export const MEDIA_TYPES: readonly MediaType[] = [
  'episode',
  'movie',
  'ova',
  'oad',
  'special',
  'pv',
  'opening',
  'ending',
  'unknown',
]

export const RELEASE_KINDS: readonly ReleaseKind[] = [
  'single',
  'range',
  'batch',
  'collection',
]

export interface ParsedRelease {
  raw: string

  titleEn: string | null
  titleZh: string | null
  titleJa: string | null

  group: string | null
  season: number | null
  seasonRaw: string | null
  episode: number | null
  episodeEnd: number | null
  episodeTitle: string | null

  mediaType: MediaType
  releaseKind: ReleaseKind

  resolution: string | null
  source: string | null
  subtitle: string | null
  codecs: string[]
  audio: string[]
  container: string | null
  version: number | null
  year: number | null
  tags: string[]

  /** Internal diagnostics; never part of the golden snapshot. */
  evidence: string[]
}
