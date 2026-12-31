export const DUPLICATE_BOUND_ERROR_PREFIX = 'Duplicate torrent already bound to task '

export function duplicateBoundErrorMessage(taskId: string, title: string): string {
  const shortTitle = title.length > 160 ? `${title.slice(0, 160)}…` : title
  return `${DUPLICATE_BOUND_ERROR_PREFIX}${taskId} (${shortTitle})`
}
