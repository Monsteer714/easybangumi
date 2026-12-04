export const QUEUE_NAMES = {
  acquisition: 'acquisition',
  transcode: 'transcode',
  maintenance: 'maintenance',
} as const

export const JOB_NAMES = {
  acquire: 'acquire',
  processFile: 'process-file',
  transcode: 'transcode',
  rssSync: 'rss-sync',
  cleanup: 'cleanup',
} as const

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
}

export interface JobsPort {
  enqueueAcquire(taskId: string): Promise<void>
  enqueueTranscode(taskId: string, episodeId: string, sourcePath: string): Promise<void>
  enqueueRssSync(feedId?: string): Promise<void>
}

export const JOBS_PORT = Symbol('JOBS_PORT')
