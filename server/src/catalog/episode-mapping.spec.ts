import { describe, expect, it } from 'vitest'
import type { BangumiEpisode } from '../bangumi/bangumi.client'
import {
  MAX_BANGUMI_EPISODE_ID,
  mapBangumiEpisodes,
  validateBangumiEpisodeId,
} from './episode-mapping'

describe('Bangumi episode mapping', () => {
  it('accepts only positive int32 episode ids', () => {
    expect(validateBangumiEpisodeId(1)).toBe(1)
    expect(validateBangumiEpisodeId(MAX_BANGUMI_EPISODE_ID)).toBe(MAX_BANGUMI_EPISODE_ID)
    for (const invalid of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      MAX_BANGUMI_EPISODE_ID + 1,
      '1',
      null,
      undefined,
    ]) {
      expect(validateBangumiEpisodeId(invalid)).toBeNull()
    }
  })

  it('maps main-story episodes with shared number/title/date/duration rules', () => {
    const episodes: BangumiEpisode[] = [
      {
        id: 1002,
        type: 0,
        ep: 2,
        sort: 10,
        name: 'Second',
        name_cn: '第二话',
        airdate: '2023-10-06',
        duration: '00:24:00',
      },
      { id: 1001, type: 0, sort: 1, name: 'First', airdate: '2023-09-29' },
      { id: 1009, type: 1, ep: 3, name: 'Special' },
      { id: 1003, ep: 0, name: 'No number' },
      { id: 1004, ep: 2, name: 'Duplicate number' },
      { id: 0, ep: 4, name_cn: 'Invalid id' },
      { id: 1005, ep: 5, name: '', duration: 'bad' },
    ]

    const mapped = mapBangumiEpisodes(episodes)

    expect(mapped).toEqual([
      {
        bangumiEpisodeId: 1001,
        number: 1,
        sort: 1,
        title: 'First',
        titleJa: 'First',
        airDate: new Date('2023-09-29T00:00:00.000Z'),
        durationSec: null,
      },
      {
        bangumiEpisodeId: 1002,
        number: 2,
        sort: 10,
        title: '第二话',
        titleJa: 'Second',
        airDate: new Date('2023-10-06T00:00:00.000Z'),
        durationSec: 1440,
      },
      {
        bangumiEpisodeId: null,
        number: 4,
        sort: null,
        title: 'Invalid id',
        titleJa: null,
        airDate: null,
        durationSec: null,
      },
      {
        bangumiEpisodeId: 1005,
        number: 5,
        sort: null,
        title: '第 5 话',
        titleJa: null,
        airDate: null,
        durationSec: null,
      },
    ])
  })

  it('uses the numeric title fallback for fractional episodes', () => {
    const mapped = mapBangumiEpisodes([{ id: 7, ep: 1.5 }])
    expect(mapped[0]?.title).toBe('第 1.5 话')
    expect(mapped[0]?.sort).toBeNull()
  })
})
