export const WORKER_HEARTBEAT_KEY = 'easybangumi:worker:heartbeat'
export const WORKER_HEARTBEAT_TTL_MS = 30_000

export interface WorkerHeartbeat {
  pid: number
  startedAt: string
  updatedAt: string
  queues: string[]
  jobsCompleted: number
  jobsFailed: number
}
