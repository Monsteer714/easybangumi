import { describe, expect, it, vi } from 'vitest'
import {
  matchRelease,
  matchReleaseWithFallback,
  releaseDisplayTitle,
  releaseTitleCandidates,
} from './match'
import type { ParsedRelease } from './types'

function makeParsed(overrides: Partial<ParsedRelease> = {}): ParsedRelease {
  return {
    raw: 'test',
    titleEn: null,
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

const RESULT = {
  animeId: 'anime-1',
  slug: 'bgm-1',
  titleCn: 'Test Anime',
  confidence: 1,
  imported: false,
  source: 'alias',
}

describe('releaseTitleCandidates', () => {
  it('orders Chinese, English, then Japanese slots and dedupes', () => {
    expect(
      releaseTitleCandidates(
        makeParsed({
          titleZh: '中文名',
          titleEn: 'English Name',
          titleJa: '日本語名',
        }),
      ),
    ).toEqual([
      { title: '中文名', source: 'zh' },
      { title: 'English Name', source: 'en' },
      { title: '日本語名', source: 'ja' },
    ])

    expect(
      releaseTitleCandidates(
        makeParsed({ titleZh: 'Same', titleEn: 'same' }),
      ),
    ).toEqual([{ title: 'Same', source: 'zh' }])
  })

  it('does not split a bare slash title', () => {
    expect(
      releaseTitleCandidates(makeParsed({ titleEn: 'Fate/Zero' })),
    ).toEqual([{ title: 'Fate/Zero', source: 'en' }])
  })

  it('ignores empty and one-character titles', () => {
    expect(
      releaseTitleCandidates(
        makeParsed({ titleZh: ' ', titleEn: 'A', titleJa: null }),
      ),
    ).toEqual([])
  })
})

describe('matchRelease', () => {
  it('tries the Chinese title first and stops on the first match', async () => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(RESULT)

    const result = await matchRelease(
      makeParsed({ titleZh: '中文名', titleEn: 'English Name' }),
      resolve,
      { allowImport: true, year: 2026, season: null },
    )

    expect(result).toEqual(RESULT)
    expect(resolve.mock.calls.map(([title]) => title)).toEqual([
      '中文名',
      'English Name',
    ])
    expect(resolve).toHaveBeenNthCalledWith(2, 'English Name', {
      allowImport: true,
      year: 2026,
      season: null,
    })
  })

  it('returns null when every candidate fails', async () => {
    const resolve = vi.fn().mockResolvedValue(null)

    await expect(
      matchRelease(makeParsed({ titleEn: 'Unknown' }), resolve, {
        allowImport: false,
        year: null,
        season: null,
      }),
    ).resolves.toBeNull()
  })

  it('returns null when there are no title candidates', async () => {
    const resolve = vi.fn()

    await expect(
      matchRelease(makeParsed(), resolve, {
        allowImport: false,
        year: null,
        season: null,
      }),
    ).resolves.toBeNull()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('tries local aliases for all candidates before falling back to import', async () => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(RESULT)

    const result = await matchReleaseWithFallback(
      makeParsed({ titleZh: '中文名', titleEn: 'English Name' }),
      resolve,
      { allowImport: true, year: null, season: null },
    )

    expect(result).toEqual(RESULT)
    expect(resolve.mock.calls.map(([title, options]) => [title, options.allowImport])).toEqual([
      ['中文名', false],
      ['English Name', false],
      ['中文名', true],
      ['English Name', true],
    ])
  })

  it('does not attempt import fallback when auto-import is disabled', async () => {
    const resolve = vi.fn().mockResolvedValue(null)

    await expect(
      matchReleaseWithFallback(makeParsed({ titleEn: 'Unknown' }), resolve, {
        allowImport: false,
        year: null,
        season: null,
      }),
    ).resolves.toBeNull()
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('Unknown', {
      allowImport: false,
      year: null,
      season: null,
    })
  })

  it('tries the next title candidate after an out-of-range mismatch', async () => {
    const mismatch = { ...RESULT, animeId: 'anime-s1', episodeMismatch: true }
    const fitting = { ...RESULT, animeId: 'anime-s2' }
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(mismatch)
      .mockResolvedValueOnce(fitting)

    const result = await matchRelease(
      makeParsed({ titleZh: '中文名', titleEn: 'English Name' }),
      resolve,
      { allowImport: true, year: null, season: null, episode: 24 },
    )

    expect(result).toEqual(fitting)
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it('returns the first mismatch when no title candidate fits the episode', async () => {
    const mismatch = { ...RESULT, animeId: 'anime-s1', episodeMismatch: true }
    const resolve = vi.fn().mockResolvedValue(mismatch)

    const result = await matchRelease(
      makeParsed({ titleZh: '中文名', titleEn: 'English Name' }),
      resolve,
      { allowImport: true, year: null, season: null, episode: 40 },
    )

    expect(result).toEqual(mismatch)
  })

  it('does not import a new subject when a local alias mismatches the range', async () => {
    const mismatch = { ...RESULT, episodeMismatch: true }
    const resolve = vi.fn().mockResolvedValue(mismatch)

    const result = await matchReleaseWithFallback(
      makeParsed({ titleEn: 'Koori no Jouheki' }),
      resolve,
      { allowImport: true, year: null, season: null, episode: 40 },
    )

    expect(result).toEqual(mismatch)
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith(
      'Koori no Jouheki',
      expect.objectContaining({ allowImport: false }),
    )
  })
})

describe('releaseDisplayTitle', () => {
  it('prefers Chinese, then English, then Japanese', () => {
    expect(
      releaseDisplayTitle(
        makeParsed({ titleZh: '中文', titleEn: 'English', titleJa: '日本語' }),
      ),
    ).toBe('中文')
    expect(releaseDisplayTitle(makeParsed({ titleEn: 'English' }))).toBe(
      'English',
    )
    expect(releaseDisplayTitle(makeParsed())).toBe('unknown release')
  })
})
