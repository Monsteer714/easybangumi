import { describe, expect, it } from 'vitest'
import { admitRelease } from './policy'
import type { ParsedRelease } from './types'

function makeParsed(overrides: Partial<ParsedRelease> = {}): ParsedRelease {
  return {
    raw: 'test',
    titleEn: 'Test Anime',
    titleZh: null,
    titleJa: null,
    group: null,
    season: null,
    seasonRaw: null,
    episode: 1,
    episodeEnd: null,
    episodeTitle: null,
    mediaType: 'episode',
    releaseKind: 'single',
    resolution: null,
    source: null,
    subtitle: null,
    codecs: [],
    audio: [],
    container: null,
    version: null,
    year: null,
    tags: [],
    evidence: [],
    ...overrides,
  }
}

describe('admitRelease', () => {
  it('imports a single episode with a positive integer-ish number', () => {
    expect(admitRelease(makeParsed({ episode: 5 }))).toEqual({
      action: 'import',
      episode: 5,
    })
  })

  it('reviews a zero or missing episode', () => {
    expect(admitRelease(makeParsed({ episode: 0 }))).toMatchObject({
      action: 'review',
    })
    expect(admitRelease(makeParsed({ episode: null }))).toMatchObject({
      action: 'review',
    })
  })

  it.each(['range', 'batch', 'collection'] as const)(
    'reviews %s releases instead of importing a single episode',
    (releaseKind) => {
      const admission = admitRelease(
        makeParsed({ releaseKind, episode: 1, episodeEnd: 12 }),
      )
      expect(admission.action).toBe('review')
      expect(admission).toEqual(
        expect.objectContaining({ reason: expect.stringContaining(releaseKind) }),
      )
    },
  )

  it('reviews an episodeEnd marker even when releaseKind is single', () => {
    expect(
      admitRelease(makeParsed({ episodeEnd: 12, episode: 1 })),
    ).toMatchObject({ action: 'review' })
  })

  it('reviews raw SxxE ranges even when the parser kept only the first episode', () => {
    expect(
      admitRelease(
        makeParsed({
          raw: '[Group] Anime S01E01-S01E12 [1080p].mkv',
          episode: 1,
          mediaType: 'episode',
          releaseKind: 'single',
        }),
      ),
    ).toMatchObject({
      action: 'review',
      reason: expect.stringContaining('SxxE'),
    })
  })

  it('reviews movie, OVA, OAD, and special media', () => {
    for (const mediaType of ['movie', 'ova', 'oad', 'special'] as const) {
      expect(admitRelease(makeParsed({ mediaType }))).toMatchObject({
        action: 'review',
      })
    }
  })

  it.each(['pv', 'opening', 'ending'] as const)(
    'ignores %s media',
    (mediaType) => {
      expect(admitRelease(makeParsed({ mediaType }))).toMatchObject({
        action: 'ignore',
      })
    },
  )

  it('reviews unknown media', () => {
    expect(admitRelease(makeParsed({ mediaType: 'unknown' }))).toMatchObject({
      action: 'review',
    })
  })
})
