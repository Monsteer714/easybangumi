export type ApiRole = 'ADMIN' | 'MEMBER'
export type ApiAnimeStatus = 'AIRING' | 'FINISHED' | 'UPCOMING'
export type ApiLibraryStatus = 'WATCHING' | 'WISH' | 'DONE'
export type ApiMediaState = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED'

export interface ApiUser {
  id: string
  username: string
  name: string
  role: ApiRole
}

export interface ApiLoginInput {
  username: string
  password: string
}

export interface ApiRegisterInput {
  code: string
  username: string
  password: string
  name: string
}

export interface ApiAnimeSummary {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  year: number | null
  season: string | null
  status: ApiAnimeStatus
  weekday: number | null
  airTime: string | null
  totalEpisodes: number | null
  airedEpisodes: number
  studio: string | null
  source: string | null
  rating: number | null
  rank: number | null
  votes: number | null
  tags: unknown
  genres: string[]
  episodeCount: number
}

export interface ApiEpisodeMediaSummary {
  state: ApiMediaState
  hlsPath: string | null
  directPath: string | null
  subtitleTracks: unknown
}

export interface ApiEpisodeSummary {
  id: string
  number: number
  sort: number | null
  title: string | null
  titleJa: string | null
  airDate: string | null
  durationSec: number | null
  mediaSource: ApiEpisodeMediaSummary | null
}

export interface ApiAnimeDetail extends ApiAnimeSummary {
  synopsis: string | null
  mediaReadyCount: number
  episodes: ApiEpisodeSummary[]
}

export interface ApiAnimeList {
  items: ApiAnimeSummary[]
  total: number
  page: number
  pageSize: number
}

export interface ApiCalendarDay {
  weekday: number
  items: ApiAnimeSummary[]
}

export interface ApiLibraryAnime {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  year: number | null
  season: string | null
  status: ApiAnimeStatus
  totalEpisodes: number | null
  airedEpisodes: number
  rating: number | null
  genres: string[]
}

export interface ApiLibraryEpisode {
  id: string
  animeId: string
  number: number
  title: string | null
  titleJa: string | null
  durationSec: number | null
}

export interface ApiProgress {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: string
  episode: ApiLibraryEpisode
}

export interface ApiLibraryEntry {
  animeId: string
  status: ApiLibraryStatus
  addedAt: string
  updatedAt: string
  anime: ApiLibraryAnime
  latestProgress: ApiProgress | null
}

export interface ApiContinueWatchingItem extends ApiProgress {
  anime: ApiLibraryAnime
}

export interface ApiLibraryStats {
  statusCounts: Record<ApiLibraryStatus, number>
  episodesWatched: number
  minutesWatched: number
  hoursWatched: number
}

export interface ApiSavedLibraryEntry {
  animeId: string
  status: ApiLibraryStatus
  addedAt: string
  updatedAt: string
}

export interface ApiDeleteResult {
  deleted: boolean
}

export interface ApiProgressInput {
  positionSec: number
  durationSec: number
  completed?: boolean
  clientUpdatedAt?: string
}

export interface ApiSavedProgress {
  episodeId: string
  positionSec: number
  durationSec: number
  completed: boolean
  updatedAt: string
}

export interface ApiSubtitleTrack {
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

export interface ApiPlaybackEpisode {
  id: string
  number: number
  title: string | null
  titleJa: string | null
  airDate: string | null
  durationSec: number | null
}

export interface ApiPlaybackAnime {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  coverPath: string | null
  year: number | null
  season: string | null
  status: ApiAnimeStatus
  totalEpisodes: number | null
  airedEpisodes: number
}

export interface ApiPlaybackMediaSource {
  id: string
  state: ApiMediaState
  width: number | null
  height: number | null
  bitrateKbps: number | null
  posterUrl: string | null
}

export interface ApiPlaybackReady {
  ready: true
  episode: ApiPlaybackEpisode
  anime: ApiPlaybackAnime
  mediaSource: ApiPlaybackMediaSource
  hlsUrl: string | null
  directUrl: string | null
  subtitles: ApiSubtitleTrack[]
  trickplayUrl: string | null
  durationSec: number | null
  width: number | null
  height: number | null
}

export interface ApiPlaybackProcessing {
  ready: false
  reason: 'processing'
}

export interface ApiPlaybackFailed {
  ready: false
  reason: 'failed'
  error: string | null
}

export type ApiTaskState =
  | 'QUEUED'
  | 'SCRAPING'
  | 'DOWNLOADING'
  | 'IDENTIFYING'
  | 'TRANSCODING'
  | 'SEEDING'
  | 'READY'
  | 'FAILED'
  | 'NEEDS_REVIEW'

export interface ApiDownloadTask {
  id: string
  infohash: string | null
  title: string
  magnet: string | null
  sourceUrl: string | null
  animeId: string | null
  episodeId: string | null
  state: ApiTaskState
  progress: number
  speedBps: string | null
  etaSec: number | null
  savePath: string | null
  error: string | null
  fileName: string | null
  matchConfidence: number | null
  matchedEpisode: number | null
  needsReview: boolean
  paused?: boolean
  createdAt: string
  updatedAt: string
}

export interface ApiTaskList {
  items: ApiDownloadTask[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface ApiCreateMagnetInput {
  magnet: string
  title?: string
}

export interface ApiConfirmMatchInput {
  animeId: string
  episodeNumber: number
}

export type ApiRssFeedKind = 'SINGLE' | 'AGGREGATE'

export interface ApiRssFeed {
  id: string
  name: string
  url: string
  kind: ApiRssFeedKind
  animeId: string | null
  autoImport: boolean
  episodeOffset: number
  active: boolean
  lastSyncAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface ApiRssSyncFeedResult {
  feedId: string
  feedName: string
  created: number
  skipped: number
  review: number
  failed: number
  error?: string
}

export interface ApiRssSyncSummary {
  feeds: ApiRssSyncFeedResult[]
  created: number
  skipped: number
  review: number
  failed: number
}

export type ApiRssItemState = 'PENDING' | 'MATCHED' | 'NEEDS_REVIEW' | 'TASK_CREATED' | 'FAILED'

export interface ApiRssItem {
  id: string
  feedId: string
  feedName: string
  title: string
  parsedTitle: string | null
  season: number | null
  episode: number | null
  state: ApiRssItemState
  error: string | null
  matchConfidence: number | null
  animeId: string | null
  animeTitle: string | null
  animeSlug: string | null
  taskId: string | null
  taskState: ApiTaskState | null
  createdAt: string
  updatedAt: string
}

export interface ApiRssSyncQueued {
  jobId: string
  status: 'queued' | 'existing'
}

export interface ApiRssSyncJob {
  id: string
  state: string
  result?: ApiRssSyncSummary
  error?: string
}

export interface ApiRssItemList {
  items: ApiRssItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface ApiBindRssItemInput {
  animeId: string
  episodeNumber?: number
  rememberOffset?: boolean
}

export interface ApiBangumiSearchItem {
  bangumiId: number
  name: string
  nameCn: string | null
  year: number | null
  episodes: number | null
  image: string | null
  rating: number | null
  imported: boolean
  animeId: string | null
  slug: string | null
}

export interface ApiBangumiSearchResult {
  items: ApiBangumiSearchItem[]
}

export interface ApiCatalogImportResult {
  created: boolean
  anime: {
    id: string
    slug: string
    titleCn: string
    titleJa: string
    year: number | null
    status: ApiAnimeStatus
    totalEpisodes: number | null
    coverPath: string | null
  }
  episodeCount: number
  coverDownloaded: boolean
}

export interface ApiCreateFeedInput {
  name: string
  url: string
  kind?: ApiRssFeedKind
  animeId?: string
  autoImport?: boolean
  episodeOffset?: number
}

export interface ApiUpdateFeedInput {
  name?: string
  url?: string
  active?: boolean
  kind?: ApiRssFeedKind
  animeId?: string | null
  autoImport?: boolean
  episodeOffset?: number
}

export interface ApiAcquisitionStats {
  total: number
  byState: Record<ApiTaskState, number>
  feeds: { total: number; active: number }
}

export interface ApiQueueCounts {
  wait: number
  active: number
  completed: number
  failed: number
  delayed: number
  paused: number
}

export interface ApiWorkerHeartbeat {
  pid: number
  startedAt: string
  updatedAt: string
  queues: string[]
  jobsCompleted: number
  jobsFailed: number
}

export interface ApiSystemStatus {
  time: string
  uptimeSec: number
  memoryRssBytes: number
  nodeVersion: string
  database: { ok: boolean; latencyMs: number }
  redis: { ok: boolean; latencyMs: number }
  worker: {
    online: boolean
    ageMs: number | null
    heartbeat: ApiWorkerHeartbeat | null
  }
  queues: {
    acquisition: ApiQueueCounts
    transcode: ApiQueueCounts
    maintenance: ApiQueueCounts
  }
  tasks: {
    total: number
    byState: Record<ApiTaskState, number>
    stalledDownloads: number
    timedOut: number
  }
}

export interface ApiDeleteTaskResult {
  id: string
  deleted: true
}

export interface ApiTaskControlResult {
  id: string
  paused: boolean
}

export type ApiPlaybackResponse = ApiPlaybackReady | ApiPlaybackProcessing | ApiPlaybackFailed

export type ApiRoomStatus = 'OPEN' | 'CLOSED'
export type ApiRoomRole = 'HOST' | 'CO_HOST' | 'GUEST'
export type ApiRoomPlaybackStatus = 'playing' | 'paused' | 'buffering'

export interface ApiRoomUser {
  id: string
  username: string
  name: string
}

export interface ApiRoomAnime {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  coverPath: string | null
  year: number | null
  totalEpisodes: number | null
}

export interface ApiRoomEpisode {
  id: string
  number: number
  title: string | null
  titleJa: string | null
  durationSec: number | null
  anime: ApiRoomAnime
}

export interface ApiRoomSummary {
  id: string
  code: string
  name: string
  hostId: string
  episodeId: string
  status: ApiRoomStatus
  currentTime: number
  playing: boolean
  version: number
  createdAt: string
  updatedAt: string
  host: ApiRoomUser
  episode: ApiRoomEpisode
  memberCount: number
}

export interface ApiRoomState {
  roomId: string
  episodeId: string
  hostId: string
  currentTime: number
  playing: boolean
  version: number
  updatedAt: number
  status: ApiRoomPlaybackStatus
}

export interface ApiRoomMember {
  userId: string
  role: ApiRoomRole
  joinedAt: string
  lastSeenAt: string
  user: ApiRoomUser
}

export interface ApiRoomSnapshot {
  state: ApiRoomState
  serverNow: number
  members: ApiRoomMember[]
  room: ApiRoomSummary
}

export interface ApiRoomMessage {
  id: string
  roomId: string
  userId: string
  senderId: string
  body: string
  createdAt: string
  user: ApiRoomUser
}

export interface ApiRoomStateEvent {
  state: ApiRoomState
  serverNow: number
}

export interface ApiRoomPresenceEvent {
  roomId: string
  members: ApiRoomMember[]
}

export interface ApiRoomChatEvent {
  message: ApiRoomMessage
}

export interface ApiRoomPong {
  t0: number | null
  serverNow: number
}

export interface ApiRoomErrorEvent {
  code: string
  message: string
}

export interface ApiCreateRoomInput {
  episodeId: string
  name?: string
}

export interface ApiRoomControlInput {
  action: 'play' | 'pause' | 'seek' | 'buffering'
  time: number
  version: number
}
