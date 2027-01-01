import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiAnimeUpdateItem } from '../api/types'
import { animeUpdateFromApi, formatUpdateDay } from './activity'

function apiItem(overrides: Partial<ApiAnimeUpdateItem> = {}): ApiAnimeUpdateItem {
  return {
    anime: {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: 'Sousou no Frieren',
      coverPath: '/covers/frieren.jpg',
      bannerCoverPath: '/banners/frieren.jpg',
      year: 2026,
      season: '秋',
      totalEpisodes: 12,
      airedEpisodes: 4,
    },
    episode: {
      id: 'ep-4',
      animeId: 'anime-1',
      number: 4,
      title: '新的冒险',
      titleJa: null,
      durationSec: 1440,
    },
    day: '2027-01-01',
    readyAt: '2026-12-31T16:30:00.000Z',
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('animeUpdateFromApi', () => {
  it('maps titles, artwork, episode metadata, and parsed readyAt', () => {
    const item = apiItem()

    expect(animeUpdateFromApi(item)).toEqual({
      key: 'anime-1:2027-01-01',
      animeId: 'anime-1',
      slug: 'frieren',
      title: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      cover: '/covers/frieren.jpg',
      banner: '/banners/frieren.jpg',
      episodeNumber: 4,
      episodeTitle: '新的冒险',
      day: '2027-01-01',
      readyAt: Date.parse('2026-12-31T16:30:00.000Z'),
    })
  })

  it('falls back to the Japanese title when the Chinese title is empty', () => {
    const item = apiItem({
      anime: { ...apiItem().anime, titleCn: '', titleJa: '葬送のフリーレン' },
    })

    expect(animeUpdateFromApi(item).title).toBe('葬送のフリーレン')
  })

  it('falls back across cover and banner artwork and to empty strings', () => {
    const onlyBanner = apiItem({
      anime: {
        ...apiItem().anime,
        coverPath: null,
        bannerCoverPath: '/banners/frieren.jpg',
      },
    })
    expect(animeUpdateFromApi(onlyBanner)).toMatchObject({
      cover: '/banners/frieren.jpg',
      banner: '/banners/frieren.jpg',
    })

    const onlyCover = apiItem({
      anime: { ...apiItem().anime, coverPath: '/covers/frieren.jpg', bannerCoverPath: null },
    })
    expect(animeUpdateFromApi(onlyCover)).toMatchObject({
      cover: '/covers/frieren.jpg',
      banner: '/covers/frieren.jpg',
    })

    const neither = apiItem({
      anime: { ...apiItem().anime, coverPath: null, bannerCoverPath: null },
    })
    expect(animeUpdateFromApi(neither)).toMatchObject({ cover: '', banner: '' })
  })

  it('uses the current time when readyAt is not a valid date', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const item = apiItem({ readyAt: 'not-a-date' })

    expect(animeUpdateFromApi(item).readyAt).toBe(1_800_000_000_000)
  })
})

describe('formatUpdateDay', () => {
  it('returns non-matching input unchanged', () => {
    expect(formatUpdateDay('2027-1-2')).toBe('2027-1-2')
    expect(formatUpdateDay('')).toBe('')
  })
})
