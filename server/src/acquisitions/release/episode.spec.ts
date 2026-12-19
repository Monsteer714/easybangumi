import { describe, expect, it } from 'vitest'
import {
  animeSeason,
  applyEpisodeOffset,
  episodeFitsAnime,
  episodeRangeReviewReason,
  resolveEpisodeNumber,
  shouldApplyEpisodeOffset,
} from './episode'
import { parseChineseNumber, seasonFromTitle, stripSeasonMarkers } from '../title-similarity'

describe('parseChineseNumber', () => {
  it('parses decimal, tens and hundreds forms and rejects invalid numerals', () => {
    expect(parseChineseNumber('12')).toBe(12)
    expect(parseChineseNumber('十')).toBe(10)
    expect(parseChineseNumber('十二')).toBe(12)
    expect(parseChineseNumber('二十')).toBe(20)
    expect(parseChineseNumber('二十三')).toBe(23)
    expect(parseChineseNumber('一百')).toBe(100)
    expect(parseChineseNumber('一百零三')).toBe(103)
    expect(parseChineseNumber('二百三')).toBe(203)
    expect(parseChineseNumber('零')).toBe(0)
    expect(parseChineseNumber('一二')).toBeNull()
    expect(parseChineseNumber('百百')).toBeNull()
  })
})

describe('seasonFromTitle', () => {
  it('reads Arabic, Chinese-numeral and English season markers', () => {
    expect(seasonFromTitle('药屋少女的呢喃 第三季')).toBe(3)
    expect(seasonFromTitle('某作品 第十二季')).toBe(12)
    expect(seasonFromTitle('Title 第2季')).toBe(2)
    expect(seasonFromTitle('Title Season 2')).toBe(2)
    expect(seasonFromTitle('Title')).toBeNull()
    expect(stripSeasonMarkers('药屋少女的呢喃 第三季后半').trim()).toBe('药屋少女的呢喃')
  })
})

describe('animeSeason', () => {
  it('reads a season number from any title slot', () => {
    expect(animeSeason(['冰之城墙 第二季', '氷の城壁 第2期'])).toBe(2)
    expect(animeSeason(['药屋少女的呢喃 第三季'])).toBe(3)
    expect(animeSeason(['某作品 第十二季'])).toBe(12)
    expect(animeSeason([null, "Frieren: Beyond Journey's End Season 2"])).toBe(2)
  })

  it('defaults to the first season when no title carries a number', () => {
    expect(animeSeason(['冰之城墙', '氷の城壁'])).toBe(1)
  })
})

describe('applyEpisodeOffset', () => {
  it('maps an absolute sequel episode to the season-relative number', () => {
    expect(applyEpisodeOffset(24, -14)).toBe(10)
  })

  it('keeps the parsed number when the offset is zero', () => {
    expect(applyEpisodeOffset(10, 0)).toBe(10)
  })
})

describe('episodeFitsAnime', () => {
  it('accepts a positive episode within the known total', () => {
    expect(episodeFitsAnime(10, 13)).toBe(true)
    expect(episodeFitsAnime(13, 13)).toBe(true)
  })

  it('rejects an episode beyond the known total', () => {
    expect(episodeFitsAnime(24, 13)).toBe(false)
  })

  it('accepts a positive episode when the total is unknown', () => {
    expect(episodeFitsAnime(24, null)).toBe(true)
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the non-positive or non-finite episode %s',
    (episode) => {
      expect(episodeFitsAnime(episode, 13)).toBe(false)
    },
  )
})

describe('shouldApplyEpisodeOffset', () => {
  it('applies an unmarked absolute episode that is out of range', () => {
    expect(shouldApplyEpisodeOffset(null, 2, 24, 13, -14)).toBe(true)
  })

  it('does not apply the offset when the release names the target season', () => {
    expect(shouldApplyEpisodeOffset(2, 2, 1, 13, -14)).toBe(false)
  })

  it('does not use the offset to force an out-of-range relative episode into range', () => {
    expect(shouldApplyEpisodeOffset(2, 2, 20, 13, -14)).toBe(false)
  })

  it('does not apply the offset to an episode already inside the season range', () => {
    expect(shouldApplyEpisodeOffset(null, 2, 10, 13, -14)).toBe(false)
  })

  it('does not apply a zero offset', () => {
    expect(shouldApplyEpisodeOffset(null, 2, 24, 13, 0)).toBe(false)
  })

  it('does not apply an unsupported positive offset', () => {
    expect(shouldApplyEpisodeOffset(null, 2, 1, 13, 12)).toBe(false)
  })
})

describe('resolveEpisodeNumber', () => {
  it('maps an unmarked absolute episode through the anime offset', () => {
    expect(resolveEpisodeNumber(24, null, 2, 13, 0, -14)).toBe(10)
  })

  it('keeps a season-marked relative episode unchanged', () => {
    expect(resolveEpisodeNumber(1, 2, 2, 13, 0, -14)).toBe(1)
  })

  it('keeps an out-of-range season-marked episode out of range', () => {
    expect(resolveEpisodeNumber(20, 2, 2, 13, 0, -14)).toBe(20)
  })

  it('prefers a non-zero per-feed override', () => {
    expect(resolveEpisodeNumber(56, null, 3, 12, -48, -14)).toBe(8)
  })

  it('never applies both offsets', () => {
    expect(resolveEpisodeNumber(56, null, 3, 12, 0, -48)).toBe(8)
  })

  it('leaves the episode unchanged for an unsupported positive offset', () => {
    expect(resolveEpisodeNumber(1, null, 2, 13, 0, 12)).toBe(1)
  })
})

describe('episodeRangeReviewReason', () => {
  it('returns a review reason for an out-of-range episode', () => {
    expect(episodeRangeReviewReason('冰之城墙 第二季', 24, 13)).toMatch(
      /Episode 24 is outside 冰之城墙 第二季 \(13 episodes\)/,
    )
  })

  it('accepts an in-range episode', () => {
    expect(episodeRangeReviewReason('冰之城墙 第二季', 10, 13)).toBeNull()
  })

  it('accepts an episode when the total is unknown', () => {
    expect(episodeRangeReviewReason('New Anime', 24, null)).toBeNull()
  })

  it('rejects a non-positive episode', () => {
    expect(episodeRangeReviewReason('New Anime', 0, 12)).toMatch(/positive episode/)
  })
})
