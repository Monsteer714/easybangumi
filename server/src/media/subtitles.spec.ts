import { describe, expect, it } from 'vitest'
import {
  applyDefaultSubtitle,
  externalSubtitleFiles,
  externalSubtitleLanguage,
  isBitmapSubtitleCodec,
  isPgsSubtitleCodec,
  isTextSubtitleCodec,
  normalizeSubtitleLanguage,
  subtitleLabel,
  type SubtitleTrack,
} from './subtitles'

function track(overrides: Partial<SubtitleTrack>): SubtitleTrack {
  return {
    src: '/media/subtitles/a/e/t.vtt',
    label: '字幕',
    language: null,
    default: false,
    forced: false,
    kind: 'subtitles',
    source: 'internal',
    format: 'vtt',
    ...overrides,
  }
}

describe('subtitle helpers', () => {
  it('normalizes language tags and aliases', () => {
    expect(normalizeSubtitleLanguage('zh')).toBe('zh-Hans')
    expect(normalizeSubtitleLanguage('CHS')).toBe('zh-Hans')
    expect(normalizeSubtitleLanguage('zh_TW')).toBe('zh-Hant')
    expect(normalizeSubtitleLanguage('繁體')).toBe('zh-Hant')
    expect(normalizeSubtitleLanguage('chi', '繁體中文')).toBe('zh-Hant')
    expect(normalizeSubtitleLanguage('chi', '简体中文')).toBe('zh-Hans')
    expect(normalizeSubtitleLanguage('jpn')).toBe('ja')
    expect(normalizeSubtitleLanguage('eng')).toBe('en')
    expect(normalizeSubtitleLanguage('fr')).toBe('fr')
    expect(normalizeSubtitleLanguage(null)).toBeNull()
  })

  it('classifies text and bitmap subtitle codecs', () => {
    expect(isTextSubtitleCodec('ass')).toBe(true)
    expect(isTextSubtitleCodec('mov_text')).toBe(true)
    expect(isTextSubtitleCodec('hdmv_pgs_subtitle')).toBe(false)
    expect(isBitmapSubtitleCodec('hdmv_pgs_subtitle')).toBe(true)
    expect(isBitmapSubtitleCodec('dvd_subtitle')).toBe(true)
    expect(isBitmapSubtitleCodec('ass')).toBe(false)
    expect(isPgsSubtitleCodec('hdmv_pgs_subtitle')).toBe(true)
    expect(isPgsSubtitleCodec('HDMV_PGS_SUBTITLE')).toBe(true)
    expect(isPgsSubtitleCodec('dvd_subtitle')).toBe(false)
    expect(isPgsSubtitleCodec(null)).toBe(false)
  })

  it('finds matching sidecar files and language tokens', () => {
    const files = [
      'episode.mkv',
      'episode.zh-Hans.ass',
      'episode.zh-Hant.forced.srt',
      'episode.srt',
      'other.zh-Hans.srt',
      'episode.fonts.ass',
    ]

    expect(externalSubtitleFiles('episode', files)).toEqual([
      { name: 'episode.zh-Hans.ass', token: 'zh-Hans', forced: false },
      { name: 'episode.zh-Hant.forced.srt', token: 'zh-Hant.forced', forced: true },
      { name: 'episode.srt', token: null, forced: false },
    ])
    expect(externalSubtitleLanguage('zh-Hant.forced')).toBe('zh-Hant')
    expect(externalSubtitleLanguage(null)).toBeNull()
  })

  it('labels tracks by language and source', () => {
    expect(subtitleLabel('zh-Hans', 'internal', '简体')).toBe('简体中文 · 内挂')
    expect(subtitleLabel('zh-Hant', 'external', null)).toBe('繁體中文 · 外挂')
    expect(subtitleLabel(null, 'external', '字幕组')).toBe('字幕 · 外挂 · 字幕组')
  })

  it('defaults simplified internal, then simplified external, then traditional', () => {
    const tracks = [
      track({ source: 'external', language: 'zh-Hans', label: '简外' }),
      track({ source: 'internal', language: 'zh-Hant', label: '繁内' }),
      track({ source: 'internal', language: 'zh-Hans', label: '简内' }),
      track({ source: 'external', language: 'zh-Hant', label: '繁外' }),
    ]

    const result = applyDefaultSubtitle(tracks)
    expect(result.find((entry) => entry.default)).toMatchObject({
      label: '简内',
      source: 'internal',
      language: 'zh-Hans',
    })
  })

  it('does not default a forced track when a full track exists', () => {
    const result = applyDefaultSubtitle([
      track({ language: 'zh-Hans', forced: true, label: '强制' }),
      track({ language: 'zh-Hant', source: 'external', label: '完整' }),
    ])

    expect(result.find((entry) => entry.default)?.label).toBe('完整')
  })
})
