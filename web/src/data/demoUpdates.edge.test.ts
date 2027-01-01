import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Anime } from '../types'

const animeList = vi.hoisted(() => [] as Anime[])

vi.mock('./anime', () => ({ animeList }))

import { demoAnimeUpdates } from './demoUpdates'

function makeAnime(overrides: Partial<Anime> = {}): Anime {
  return {
    id: 1,
    slug: 'edge-anime',
    title: '边缘番剧',
    titleJa: 'エッジアニメ',
    titleRomaji: 'Edge Anime',
    cover: '/covers/edge.jpg',
    bannerCover: '/banners/edge.jpg',
    synopsis: '',
    date: '2027-01-01',
    year: 2027,
    season: '冬',
    status: 'airing',
    totalEpisodes: 12,
    airedEpisodes: 3,
    rating: 0,
    rank: null,
    votes: 0,
    popularity: 0,
    weekday: 1,
    studio: '',
    source: '',
    genres: [],
    note: '',
    accent: ['#000', '#fff'],
    duration: 1440,
    episodes: [],
    ...overrides,
  }
}

beforeEach(() => {
  animeList.length = 0
})

describe('demoAnimeUpdates edge branches', () => {
  it('falls back to airedEpisodes when totalEpisodes is not positive and nulls a missing episode title', () => {
    animeList.push(
      makeAnime({
        slug: 'unbounded',
        airedEpisodes: 4,
        totalEpisodes: 0,
        episodes: [],
        weekday: null,
      }),
    )
    const now = Date.parse('2027-01-02T12:00:00+08:00')

    const items = demoAnimeUpdates(now)

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      slug: 'unbounded',
      episodeNumber: 4,
      episodeTitle: null,
    })
  })

  it('keeps the episode title when the matching episode has one', () => {
    animeList.push(
      makeAnime({
        slug: 'titled',
        airedEpisodes: 2,
        totalEpisodes: 12,
        episodes: [
          {
            number: 2,
            title: '第二话标题',
            titleJa: '',
            airDate: null,
            duration: 0,
          },
        ],
      }),
    )

    const items = demoAnimeUpdates()

    expect(items[0]?.episodeTitle).toBe('第二话标题')
  })
})
