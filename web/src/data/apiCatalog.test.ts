import { describe, expect, it } from 'vitest'
import { mapAnimeDetail, mapCatalogItems } from './apiCatalog'
import {
  makeAnime,
  makeApiAnime,
  makeApiDetail,
  makeApiEpisode,
  makeEpisode,
} from '../test/factories'

describe('mapCatalogItems', () => {
  it('maps every API status to the view status', () => {
    const items = mapCatalogItems([
      makeApiAnime({ slug: 'airing', status: 'AIRING' }),
      makeApiAnime({ slug: 'finished', status: 'FINISHED' }),
      makeApiAnime({ slug: 'upcoming', status: 'UPCOMING' }),
    ])

    expect(items.map((item) => item.status)).toEqual(['airing', 'finished', 'upcoming'])
  })

  it('falls back from empty titles to the demo seed, then the slug', () => {
    const seeded = mapCatalogItems(
      [makeApiAnime({ slug: 'frieren', titleCn: '', titleJa: '' })],
      new Map([['frieren', makeAnime({ title: '种子标题', titleJa: '種タイトル' })]]),
    )[0]
    const unseeded = mapCatalogItems([
      makeApiAnime({ slug: 'solo-leveling', titleCn: '', titleJa: '' }),
    ])[0]

    expect(seeded.title).toBe('种子标题')
    expect(seeded.titleJa).toBe('種タイトル')
    expect(unseeded.title).toBe('solo-leveling')
    expect(unseeded.titleJa).toBe('')
  })

  it('falls back from a missing cover to the seed, then the slug path', () => {
    const seeded = mapCatalogItems(
      [makeApiAnime({ slug: 'frieren', coverPath: null })],
      new Map([['frieren', makeAnime({ cover: '/covers/seed.jpg' })]]),
    )[0]
    const unseeded = mapCatalogItems([makeApiAnime({ slug: 'solo-leveling', coverPath: null })])[0]

    expect(seeded.cover).toBe('/covers/seed.jpg')
    expect(unseeded.cover).toBe('/covers/solo-leveling.jpg')
  })

  it('maps the optional native banner cover path without falling back to the seed', () => {
    const [withBanner] = mapCatalogItems([
      makeApiAnime({ bannerCoverPath: '/media/covers/bgm-1-banner.jpg' }),
    ])
    const [withoutBanner] = mapCatalogItems([makeApiAnime({ bannerCoverPath: null })])

    expect(withBanner.bannerCover).toBe('/media/covers/bgm-1-banner.jpg')
    expect(withoutBanner.bannerCover).toBeUndefined()
  })

  it('lets API fields win while keeping seed-only presentation fields', () => {
    const seed = makeAnime({
      title: '旧标题',
      synopsis: '种子简介',
      popularity: 42,
      note: '本地备注',
      accent: ['#111111', '#222222'],
      duration: 25,
      episodes: [makeEpisode({ number: 1, title: '种子集' })],
    })

    const [anime] = mapCatalogItems(
      [
        makeApiAnime({
          titleCn: 'API 标题',
          totalEpisodes: 28,
          genres: ['API 类型'],
        }),
      ],
      new Map([['frieren', seed]]),
    )

    expect(anime.title).toBe('API 标题')
    expect(anime.totalEpisodes).toBe(28)
    expect(anime.genres).toEqual(['API 类型'])
    expect(anime.synopsis).toBe('种子简介')
    expect(anime.popularity).toBe(42)
    expect(anime.note).toBe('本地备注')
    expect(anime.accent).toEqual(['#111111', '#222222'])
    expect(anime.duration).toBe(25)
    expect(anime.episodes[0].title).toBe('种子集')
  })

  it('does not leak demo-only fields when no seed is provided', () => {
    const [anime] = mapCatalogItems([
      makeApiAnime({ slug: 'solo-leveling', airedEpisodes: 3, coverPath: null }),
    ])

    expect(anime.id).toBe(10000)
    expect(anime.synopsis).toBe('')
    expect(anime.date).toBe('')
    expect(anime.note).toBe('')
    expect(anime.popularity).toBe(0)
    expect(anime.cover).toBe('/covers/solo-leveling.jpg')
  })

  it('creates placeholder episodes up to the aired count when no seed exists', () => {
    const [anime] = mapCatalogItems([makeApiAnime({ airedEpisodes: 3 })])

    expect(anime.episodes.map((episode) => episode.number)).toEqual([1, 2, 3])
    expect(anime.episodes.every((episode) => episode.duration === 1440)).toBe(true)
    expect(anime.episodes.every((episode) => episode.airDate === null)).toBe(true)
  })
})

describe('mapAnimeDetail', () => {
  it('sorts episodes and keeps duration seconds with a minute-based fallback', () => {
    const detail = makeApiDetail({
      episodes: [
        makeApiEpisode({ number: 3, durationSec: 1500 }),
        makeApiEpisode({ number: 1, durationSec: 1439 }),
        makeApiEpisode({ number: 2, durationSec: null }),
      ],
    })

    const anime = mapAnimeDetail(detail)

    expect(anime.episodes.map((episode) => episode.number)).toEqual([1, 2, 3])
    expect(anime.episodes.map((episode) => episode.duration)).toEqual([1439, 1440, 1500])
  })

  it('truncates air dates and rejects invalid values', () => {
    const detail = makeApiDetail({
      episodes: [
        makeApiEpisode({ number: 1, airDate: '2023-09-29T12:34:56.000Z' }),
        makeApiEpisode({ number: 2, airDate: 'not-a-date' }),
        makeApiEpisode({ number: 3, airDate: null }),
      ],
    })

    const anime = mapAnimeDetail(detail)

    expect(anime.episodes.map((episode) => episode.airDate)).toEqual(['2023-09-29', null, null])
  })

  it('uses detail synopsis and episode total over the seed', () => {
    const seed = makeAnime({ synopsis: '旧简介', totalEpisodes: 12 })

    const anime = mapAnimeDetail(
      makeApiDetail({ synopsis: '新简介', totalEpisodes: 28 }),
      new Map([['frieren', seed]]),
    )

    expect(anime.synopsis).toBe('新简介')
    expect(anime.totalEpisodes).toBe(28)
  })

  it('keeps the seed synopsis and total when the detail omits them', () => {
    const seed = makeAnime({ synopsis: '种子简介', totalEpisodes: 12 })

    const anime = mapAnimeDetail(
      makeApiDetail({ synopsis: null, totalEpisodes: null }),
      new Map([['frieren', seed]]),
    )

    expect(anime.synopsis).toBe('种子简介')
    expect(anime.totalEpisodes).toBe(12)
  })
})
