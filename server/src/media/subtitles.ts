export type SubtitleSource = 'internal' | 'external'

export interface SubtitleTrack {
  src: string
  label: string
  language: string | null
  default: boolean
  forced: boolean
  kind: 'subtitles'
  source: SubtitleSource
  format: 'vtt' | 'pgs'
}

const TEXT_SUBTITLE_CODECS = new Set([
  'ass',
  'ssa',
  'subrip',
  'srt',
  'webvtt',
  'mov_text',
  'text',
  'sami',
  'microdvd',
  'subviewer',
  'subviewer1',
  'jacosub',
  'realtext',
  'stl',
  'pjs',
  'mpl2',
  'vplayer',
])

const LANGUAGES: Record<string, string> = {
  zh: 'zh-Hans',
  'zh-cn': 'zh-Hans',
  'zh-hans': 'zh-Hans',
  chs: 'zh-Hans',
  sc: 'zh-Hans',
  chi: 'zh-Hans',
  zho: 'zh-Hans',
  简体: 'zh-Hans',
  简: 'zh-Hans',
  'zh-tw': 'zh-Hant',
  'zh-hk': 'zh-Hant',
  'zh-hant': 'zh-Hant',
  cht: 'zh-Hant',
  tc: 'zh-Hant',
  繁体: 'zh-Hant',
  繁體: 'zh-Hant',
  繁: 'zh-Hant',
  ja: 'ja',
  jpn: 'ja',
  jp: 'ja',
  日语: 'ja',
  日語: 'ja',
  日: 'ja',
  en: 'en',
  eng: 'en',
  英语: 'en',
  英語: 'en',
  英: 'en',
}

const LANGUAGE_LABELS: Record<string, string> = {
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  ja: '日本語',
  en: 'English',
}

export function isTextSubtitleCodec(codec: string | null): boolean {
  return codec !== null && TEXT_SUBTITLE_CODECS.has(codec.toLowerCase())
}

export function isPgsSubtitleCodec(codec: string | null): boolean {
  return codec?.toLowerCase() === 'hdmv_pgs_subtitle'
}

export function isBitmapSubtitleCodec(codec: string | null): boolean {
  if (!codec) return false
  const value = codec.toLowerCase()
  return (
    value === 'hdmv_pgs_subtitle' ||
    value === 'dvd_subtitle' ||
    value === 'dvb_subtitle' ||
    value === 'xsub'
  )
}

export function normalizeSubtitleLanguage(
  raw: string | null | undefined,
  title?: string | null,
): string | null {
  const value = raw?.trim().toLowerCase().replace(/_/g, '-') ?? ''
  const base = value ? (LANGUAGES[value] ?? value) : null
  const hint = title?.toLowerCase() ?? ''
  const traditional = /(?:繁體|繁体|cht|zh-hant|traditional|繁)/.test(hint)
  const simplified = /(?:简体|簡體|chs|zh-hans|simplified|简)/.test(hint)

  // Many fansub ASS tracks use the generic `chi` language tag for both
  // scripts; the track title is the reliable differentiator.
  if (base === 'zh-Hans' || base === null) {
    if (traditional) return 'zh-Hant'
    if (simplified) return 'zh-Hans'
  }
  return base
}

export function subtitleLabel(
  language: string | null,
  source: SubtitleSource,
  title?: string | null,
): string {
  const languageLabel = language ? (LANGUAGE_LABELS[language] ?? language.toUpperCase()) : '字幕'
  const sourceLabel = source === 'internal' ? '内挂' : '外挂'
  const cleanTitle = title?.trim()
  const titleLanguage = cleanTitle ? normalizeSubtitleLanguage(cleanTitle) : null
  const showTitle = cleanTitle && cleanTitle !== languageLabel && titleLanguage !== language
  return showTitle
    ? `${languageLabel} · ${sourceLabel} · ${cleanTitle}`
    : `${languageLabel} · ${sourceLabel}`
}

function languageRank(language: string | null): number {
  if (language === 'zh-Hans') return 0
  if (language === 'zh-Hant') return 1
  return 2
}

/**
 * Marks one default track. Language wins first; within the same language,
 * internal tracks win over external ones as chosen for the product.
 */
export function applyDefaultSubtitle(tracks: SubtitleTrack[]): SubtitleTrack[] {
  if (tracks.length === 0) return tracks
  const candidates = tracks.filter((track) => !track.forced)
  const pool = candidates.length > 0 ? candidates : tracks
  const selected = [...pool].sort((left, right) => {
    const language = languageRank(left.language) - languageRank(right.language)
    if (language !== 0) return language
    const source = (left.source === 'internal' ? 0 : 1) - (right.source === 'internal' ? 0 : 1)
    if (source !== 0) return source
    return left.label.localeCompare(right.label)
  })[0]
  return tracks.map((track) => ({ ...track, default: track === selected }))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface ExternalSubtitleFile {
  name: string
  token: string | null
  forced: boolean
}

/** Finds sidecar subtitle files whose stem matches the video stem. */
export function externalSubtitleFiles(baseStem: string, files: string[]): ExternalSubtitleFile[] {
  const stem = escapeRegExp(baseStem)
  const pattern = new RegExp(`^${stem}(?:[._ -]([^.]+(?:\\.[^.]+)*))?\\.(?:ass|ssa|srt|vtt)$`, 'i')
  const results: ExternalSubtitleFile[] = []
  for (const name of files) {
    const match = pattern.exec(name)
    if (!match) continue
    const token = match[1]?.trim() || null
    if (token && /^(?:fonts?|signs?|songs?|ncop|nced|preview|sample|trailer)\b/i.test(token)) {
      continue
    }
    const forced = token !== null && /\bforced\b/i.test(token)
    results.push({ name, token, forced })
  }
  return results
}

export function externalSubtitleLanguage(token: string | null): string | null {
  if (!token) return null
  const cleaned = token.replace(/[._\s]?forced\b/gi, '').trim()
  if (!cleaned) return null
  const first = cleaned.split(/[._\s]+/)[0] ?? null
  return normalizeSubtitleLanguage(first)
}
