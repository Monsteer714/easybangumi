import type { RssSyncSummary } from '../acquisitions/rss.service'

export const QUEUE_NAMES = {
  acquisition: 'acquisition',
  transcode: 'transcode',
  maintenance: 'maintenance',
  bangumi: 'bangumi',
} as const

export const JOB_NAMES = {
  acquire: 'acquire',
  processFile: 'process-file',
  transcode: 'transcode',
  rssSync: 'rss-sync',
  bangumiSync: 'bangumi-sync',
  cleanup: 'cleanup',
} as const

export const RSS_SYNC_JOB_ID_PATTERN = /^rss-sync[-:][A-Za-z0-9_:-]+$/

export interface AcquireJobData {
  taskId: string
}

export interface TranscodeJobData {
  taskId: string
  episodeId: string
  sourcePath: string
}

export interface RssSyncJobData {
  feedId?: string
  limit?: number
}

export interface BangumiSyncJobData {
  outboxId: number
}

export interface RssSyncJobInfo {
  id: string
  state: string
  result?: RssSyncSummary
  error?: string
}

export interface JobsPort {
  enqueueAcquire(taskId: string): Promise<void>
  enqueueTranscode(taskId: string, episodeId: string, sourcePath: string): Promise<void>
  enqueueRssSync(feedId?: string, limit?: number): Promise<string>
  enqueueBangumiSync(outboxId: number): Promise<void>
  getRssSyncJob(jobId: string): Promise<RssSyncJobInfo | null>
  cancelTask(taskId: string): Promise<void>
  clearTaskCancellation(taskId: string): Promise<void>
  isTaskCancelled(taskId: string): Promise<boolean>
  getCancelledTaskIds(taskIds: string[]): Promise<Set<string>>
}

export function rssSyncJobId(feedId?: string, limit?: number): string {
  return `rss-sync-${feedId ?? 'all'}-${limit ?? 'all'}`
}

export function bangumiSyncJobId(outboxId: number): string {
  return `bangumi-sync-${outboxId}`
}

export const JOBS_PORT = Symbol('JOBS_PORT')
