import type { TaskState } from '@prisma/client'

export type BatchTaskAction = 'pause' | 'resume' | 'start' | 'retry' | 'delete'

export type BatchTaskErrorCode =
  | 'NOT_FOUND'
  | 'NO_TORRENT'
  | 'INVALID_STATE'
  | 'QB_FAILED'
  | 'INTERNAL'

export interface BatchTaskResult {
  id: string
  action: BatchTaskAction
  ok: boolean
  code?: BatchTaskErrorCode
  message?: string
  paused?: boolean
  state?: TaskState
  deleted?: boolean
  alreadyDone?: boolean
}

export interface BatchTaskResultSet {
  action: BatchTaskAction
  requested: number
  succeeded: number
  failed: number
  results: BatchTaskResult[]
}
