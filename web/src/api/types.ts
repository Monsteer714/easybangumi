import type { components } from './schema'

/**
 * HTTP response and request types are generated from `docs/api/openapi.yaml`
 * (`npm run openapi:generate` in server/, then `npm run api:types` in web/).
 *
 * This module only re-exports the generated components under the Api* names
 * used by the frontend, plus Socket.IO event payloads that are not part of the
 * HTTP contract. Do not add hand-written HTTP shapes here.
 */
type Schemas = components['schemas']

export type ApiRole = Schemas['Role']
export type ApiAnimeStatus = Schemas['AnimeStatus']
export type ApiLibraryStatus = Schemas['LibraryStatus']
export type ApiMediaState = Schemas['MediaState']
export type ApiTaskState = Schemas['TaskState']
export type ApiRssFeedKind = Schemas['RssFeedKind']
export type ApiRssItemState = Schemas['RssItemState']
export type ApiRoomStatus = Schemas['RoomStatus']
export type ApiRoomRole = Schemas['RoomRole']

export type ApiUser = Schemas['AuthUser']
export type ApiAuthConfig = Schemas['AuthConfig']
export type ApiLoginInput = Schemas['LoginInput']
export type ApiRegisterInput = Schemas['RegisterInput']

export type ApiBangumiStartInput = Schemas['BangumiStartInput']
export type ApiBangumiStartResult = Schemas['BangumiStartResult']
export type ApiBangumiStatus = Schemas['BangumiStatus']
export type ApiBangumiRetryResult = Schemas['BangumiRetryResult']

export type ApiAnimeSummary = Schemas['CatalogAnime']
export type ApiEpisodeMediaSummary = Schemas['CatalogEpisodeMedia']
export type ApiEpisodeSummary = Schemas['CatalogEpisode']
export type ApiAnimeDetail = Schemas['CatalogAnimeDetail']
export type ApiAnimeList = Schemas['CatalogAnimeList']
export type ApiCalendarDay = Schemas['CalendarDay']
export type ApiAnimeUpdateAnime = Schemas['AnimeUpdateAnime']
export type ApiAnimeUpdateEpisode = Schemas['AnimeUpdateEpisode']
export type ApiAnimeUpdateItem = Schemas['AnimeUpdateItem']
export type ApiAnimeUpdatesPage = Schemas['AnimeUpdatesPage']

export type ApiLibraryAnime = Schemas['LibraryAnime']
export type ApiLibraryEpisode = Schemas['LibraryEpisode']
export type ApiProgress = Schemas['ProgressView']
export type ApiLibraryEntry = Schemas['LibraryEntry']
export type ApiContinueWatchingItem = Schemas['ContinueWatchingItem']
export type ApiProgressHistoryAnime = Schemas['ProgressHistoryAnime']
export type ApiProgressHistoryItem = Schemas['ProgressHistoryItem']
export type ApiProgressHistoryPage = Schemas['ProgressHistoryPage']
export type ApiLibraryStats = Schemas['LibraryStats']
export type ApiSavedLibraryEntry = Schemas['SavedLibraryEntry']
export type ApiDeleteResult = Schemas['DeleteLibraryEntryResult']
export type ApiProgressInput = Schemas['UpdateProgressInput']
export type ApiSavedProgress = Schemas['SavedProgress']

export type ApiSubtitleTrack = Schemas['SubtitleTrack']
export type ApiPlaybackEpisode = Schemas['PlaybackEpisode']
export type ApiPlaybackAnime = Schemas['PlaybackAnime']
export type ApiPlaybackMediaSource = Schemas['PlaybackMediaSource']
export type ApiPlaybackReady = Schemas['PlaybackReady']
export type ApiPlaybackProcessing = Schemas['PlaybackProcessing']
export type ApiPlaybackFailed = Schemas['PlaybackFailed']
export type ApiPlaybackResponse = Schemas['PlaybackResponse']

/** A download task exactly as returned by create/retry/confirm/bind. */
export type ApiTask = Schemas['DownloadTask']
/** A download task from the list/get endpoints, including qBittorrent pause state. */
export type ApiDownloadTask = Schemas['TaskItem']
export type ApiDownloadSummary = Schemas['DownloadSummary']
export type ApiTaskList = Schemas['TaskList']
export type ApiCreateMagnetInput = Schemas['CreateMagnetInput']
export type ApiConfirmMatchInput = Schemas['ConfirmMatchInput']
export type ApiTaskControlResult = Schemas['TaskPauseResult']
export type ApiDeleteTaskResult = Schemas['DeleteResult']
export type ApiBatchTaskAction = Schemas['BatchTaskAction']
export type ApiBatchTaskErrorCode = Schemas['BatchTaskErrorCode']
export type ApiBatchTaskResult = Schemas['BatchTaskResult']
export type ApiBatchTaskResultSet = Schemas['BatchTaskResultSet']
export type ApiBatchTasksInput = Schemas['BatchTasksInput']

export type ApiRssFeed = Schemas['RssFeed']
export type ApiRssSyncFeedResult = Schemas['RssSyncFeedResult']
export type ApiRssSyncSummary = Schemas['RssSyncSummary']
export type ApiRssItem = Schemas['RssItemListEntry']
export type ApiRssSyncQueued = Schemas['RssSyncEnqueueResult']
export type ApiRssSyncJob = Schemas['RssSyncJob']
export type ApiRssItemList = Schemas['RssItemList']
export type ApiRssItemBindResult = Schemas['RssItemBindResult']
export type ApiBindRssItemInput = Schemas['BindRssItemInput']
export type ApiCreateFeedInput = Schemas['CreateFeedInput']
export type ApiUpdateFeedInput = Schemas['UpdateFeedInput']

export type ApiBangumiSearchItem = Schemas['BangumiSearchItem']
export type ApiBangumiSearchResult = Schemas['BangumiSearchResult']
export type ApiCatalogImportResult = Schemas['CatalogImportResult']

export type ApiAcquisitionStats = Schemas['AcquisitionStats']
export type ApiQueueCounts = Schemas['QueueCounts']
export type ApiWorkerHeartbeat = Schemas['WorkerHeartbeat']
export type ApiSystemStatus = Schemas['SystemStatus']

export type ApiRoomUser = Schemas['RoomUser']
export type ApiRoomAnime = Schemas['RoomAnime']
export type ApiRoomEpisode = Schemas['RoomEpisode']
export type ApiRoomSummary = Schemas['RoomSummary']
export type ApiRoomState = Schemas['RoomPlaybackState']
export type ApiRoomPlaybackStatus = Schemas['RoomPlaybackState']['status']
export type ApiRoomMember = Schemas['RoomMember']
export type ApiRoomSnapshot = Schemas['RoomSnapshot']
export type ApiRoomMessage = Schemas['RoomMessage']
export type ApiCreateRoomInput = Schemas['CreateRoomInput']

// Socket.IO payloads are not part of the HTTP OpenAPI document.
export interface ApiRoomStateEvent {
  state: ApiRoomState
  serverNow: number
}

export interface ApiRoomEpisodeEvent {
  room: ApiRoomSummary
  state: ApiRoomState
  serverNow: number
}

export interface ApiRoomEpisodeInput {
  episodeId: string
  version: number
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

export interface ApiRoomControlInput {
  action: 'play' | 'pause' | 'seek' | 'buffering'
  time: number
  version: number
}
