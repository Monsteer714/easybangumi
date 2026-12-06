/** Stable prefix shared by worker failures and the manage UI. */
export const TASK_TIMEOUT_PREFIX = 'TIMEOUT: '

export function taskTimeoutError(message: string): string {
  return `${TASK_TIMEOUT_PREFIX}${message}`
}

export function isTaskTimeoutError(message: string | null | undefined): boolean {
  return Boolean(message?.startsWith(TASK_TIMEOUT_PREFIX))
}
