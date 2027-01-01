import { describe, expect, it } from 'vitest'
import { demoAnimeUpdates } from './demoUpdates'
import { formatUpdateDay } from '../lib/activity'
import { animeList } from './anime'

describe('demoAnimeUpdates', () => {
  it('synthesizes one update per airing demo anime, sorted newest first', () => {
    const now = Date.parse('2027-01-02T12:00:00+08:00')
    const items = demoAnimeUpdates(now)
    const airing = animeList.filter((anime) => anime.status === 'airing' && anime.airedEpisodes > 0)

    expect(items).toHaveLength(airing.length)
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length)
    expect(
      items.every((item, index) => index === 0 || items[index - 1].readyAt >= item.readyAt),
    ).toBe(true)
    for (const item of items) {
      expect(item.episodeNumber).toBeGreaterThan(0)
      expect(item.episodeNumber).toBeLessThanOrEqual(
        airing.find((anime) => anime.slug === item.slug)!.airedEpisodes,
      )
      expect(item.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(item.readyAt).toBeLessThanOrEqual(now)
      expect(item.cover).not.toBe('')
      expect(item.banner).not.toBe('')
    }
  })

  it('maps Sunday to weekday 7 when computing the latest airing slot', () => {
    const sundayNoon = new Date(2027, 0, 3, 12, 0, 0)
    expect(sundayNoon.getDay()).toBe(0)

    const items = demoAnimeUpdates(sundayNoon.getTime())

    expect(items.length).toBeGreaterThan(0)
    expect(items.every((item) => item.readyAt <= sundayNoon.getTime())).toBe(true)
  })
})

describe('formatUpdateDay', () => {
  it('formats YYYY-MM-DD as a Chinese date label', () => {
    expect(formatUpdateDay('2027-01-02')).toBe('2027年1月2日')
    expect(formatUpdateDay('2026-12-31')).toBe('2026年12月31日')
    expect(formatUpdateDay('not-a-day')).toBe('not-a-day')
  })
})
