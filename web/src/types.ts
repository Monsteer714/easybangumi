export type AnimeStatus = 'airing' | 'finished' | 'upcoming'

export interface Episode {
  number: number
  title: string
  titleJa: string
  airDate: string | null
  duration: number
}

export interface Anime {
  id: number
  slug: string
  title: string
  titleJa: string
  titleRomaji: string
  cover: string
  bannerCover?: string
  synopsis: string
  date: string
  year: number | null
  season: string
  status: AnimeStatus
  totalEpisodes: number
  airedEpisodes: number
  rating: number
  rank: number | null
  votes: number
  popularity: number
  weekday: number | null
  studio: string
  source: string
  genres: string[]
  note: string
  accent: [string, string]
  duration: number
  episodes: Episode[]
}

export type LibraryStatus = 'watching' | 'wish' | 'done'

export interface LibraryEntry {
  slug: string
  status: LibraryStatus
  addedAt: number
}

export interface ProgressEntry {
  slug: string
  episode: number
  seconds: number
  duration: number
  updatedAt: number
}

export interface RoomParticipant {
  name: string
  color: string
}

export interface WatchRoom {
  id: string
  name: string
  animeSlug: string
  episode: number
  host: RoomParticipant
  participants: RoomParticipant[]
  code: string
  startedAt: number
  tag: string
  custom?: boolean
  memberCount?: number
}

export interface ChatMessage {
  id: string
  author: string
  color: string
  text: string
  time: number
  self?: boolean
}

export interface DanmakuItem {
  id: number
  time: number
  text: string
  color?: string
  lane: number
}

export type DownloadState =
  'downloading' | 'queued' | 'stalled' | 'paused' | 'seeding' | 'checking' | 'error' | 'unknown'

export interface DownloadTask {
  id: string
  title: string
  animeSlug: string | null
  kind: 'magnet' | 'rss'
  state:
    | 'scraping'
    | 'identifying'
    | 'downloading'
    | 'transcoding'
    | 'seeding'
    | 'done'
    | 'failed'
    | 'needs_review'
  progress: number
  detail: string
  size: string
  speed?: string
  eta?: string
  timedOut?: boolean
  stalled?: boolean
  paused?: boolean
  canStart?: boolean
  downloadState?: DownloadState | null
  downloadProgress?: number | null
  downloadSpeedBps?: number | null
  downloadEtaSec?: number | null
  torrentState?: string | null
  downloadStale?: boolean
}

export interface ScrapeCandidate {
  id: string
  animeSlug: string
  fileName: string
  confidence: number
  episode: number
  source: string
}
