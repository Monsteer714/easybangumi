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
