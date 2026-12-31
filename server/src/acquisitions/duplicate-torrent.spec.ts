import { describe, expect, it } from 'vitest'
import { DUPLICATE_BOUND_ERROR_PREFIX, duplicateBoundErrorMessage } from './duplicate-torrent'

describe('duplicateBoundErrorMessage', () => {
  it('formats short and long existing task titles', () => {
    expect(duplicateBoundErrorMessage('task-1', 'short title')).toBe(
      `${DUPLICATE_BOUND_ERROR_PREFIX}task-1 (short title)`,
    )
    const boundaryTitle = 'y'.repeat(160)
    expect(duplicateBoundErrorMessage('task-boundary', boundaryTitle)).toBe(
      `${DUPLICATE_BOUND_ERROR_PREFIX}task-boundary (${boundaryTitle})`,
    )
    const longTitle = 'x'.repeat(200)
    expect(duplicateBoundErrorMessage('task-2', longTitle)).toBe(
      `${DUPLICATE_BOUND_ERROR_PREFIX}task-2 (${'x'.repeat(160)}…)`,
    )
  })
})
