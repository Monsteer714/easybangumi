export const WATCHED_RATIO = 0.9

export interface CompletionFields {
  positionSec: number
  durationSec: number
  completed?: boolean | null
}

export function isEpisodeCompleted(row: CompletionFields): boolean {
  return (
    row.completed === true ||
    (row.durationSec > 0 && row.positionSec / row.durationSec >= WATCHED_RATIO)
  )
}
