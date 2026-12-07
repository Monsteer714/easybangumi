/** Stable prefixes shared by worker failures and the manage UI. */
export const TASK_TIMEOUT_PREFIX = 'TIMEOUT: '
export const TASK_STALLED_PREFIX = 'STALLED: '

export function taskTimeoutError(message: string): string {
  return `${TASK_TIMEOUT_PREFIX}${message}`
}

export function taskStalledError(message: string): string {
  return `${TASK_STALLED_PREFIX}${message}`
}
