import { describe, expect, it } from 'vitest'
import { mapWithConcurrency } from './concurrency'

describe('mapWithConcurrency', () => {
  it('preserves input order when work resolves out of order', async () => {
    const results = await mapWithConcurrency([3, 2, 1], 3, async (value) => {
      await new Promise((resolve) => setTimeout(resolve, value * 5))
      return value * 2
    })

    expect(results).toEqual([6, 4, 2])
  })

  it('keeps at most the requested number of calls in flight', async () => {
    let active = 0
    let peak = 0
    const releases: Array<() => void> = []
    let signalFirstWave!: () => void
    const firstWave = new Promise<void>((resolve) => {
      signalFirstWave = resolve
    })

    const run = mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (value) => {
      active += 1
      peak = Math.max(peak, active)
      if (active === 3) signalFirstWave()
      await new Promise<void>((resolve) => {
        releases.push(() => {
          active -= 1
          resolve()
        })
      })
      return value
    })

    await firstWave
    expect(peak).toBe(3)

    const drain = setInterval(() => {
      for (const release of releases.splice(0)) release()
    }, 0)
    const results = await run
    clearInterval(drain)

    expect(results).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(peak).toBe(3)
  })

  it('returns an empty result for no items', async () => {
    await expect(mapWithConcurrency([], 3, async () => 1)).resolves.toEqual([])
  })

  it('propagates a mapper rejection', async () => {
    await expect(
      mapWithConcurrency([1, 2], 2, async (value) => {
        if (value === 2) throw new Error('boom')
        return value
      }),
    ).rejects.toThrow('boom')
  })
})
