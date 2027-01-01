import { CHINESE_SEASON_PATTERN, parseChineseNumber } from '../title-similarity'
import { normalizeReleaseText } from './normalize'
import { scanReleaseSegments, type ReleaseSegment } from './segment'
import type { MediaType, ParsedRelease, ReleaseKind } from './types'

const MAX_SCAN_LENGTH = 4096
const MAX_TITLE_LENGTH = 300
const MAX_GROUP_LENGTH = 60

const KANA_CHARS = /[\u3040-\u30ff]/
const HAN_CHARS = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LATIN_LETTERS = /[A-Za-z]/
const MEANINGFUL_CHARS = /[A-Za-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/

const SXXE_PATTERN =
  /(?<![A-Za-z0-9])S(\d{1,2})[ ._-]?E(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?(?![A-Za-z0-9])/i
const SEASON_EPISODE_WORD_PATTERN =
  /(?<![A-Za-z0-9])Season\s*(\d{1,2})\s*Episode\s*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?/i
const SEASON_EPISODE_DASH_PATTERN =
  /(?<![A-Za-z0-9])Season\s*(\d{1,2})\s*[-–—~:]\s*(?:EP?|E)\s*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?/i
const ORDINAL_SEASON_PATTERN = /(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+Season(?![A-Za-z0-9])/i
const NAMED_SEASON_PATTERN = /(?<![A-Za-z0-9])Season\s*(\d{1,2})(?![A-Za-z0-9])/i
const SHORT_SEASON_PATTERN = /(?<![A-Za-z0-9])S(\d{1,2})(?![A-Za-z0-9])/i

const ALL_EPISODES_PATTERN = /全\s*(\d{1,4})\s*[话話集]/i
const EP_RANGE_PATTERN =
  /(?<![A-Za-z0-9./])(?:EP|E)\s*(\d{1,4}(?:\.\d+)?)\s*[-~–—]\s*(?:EP|E)\s*(\d{1,4}(?:\.\d+)?)(?:\s*v(\d{1,3}))?(?:\s*[话話集])?/i
const RANGE_PATTERN =
  /(?<![\d./])(?:第\s*)?(\d{1,4}(?:\.\d+)?)\s*[-~–—]\s*(?:第\s*)?(\d{1,4}(?:\.\d+)?)(?:\s*v(\d{1,3}))?(?:\s*[话話集])?/i
const CHINESE_EPISODE_PATTERN = /第\s*(\d{1,4}(?:\.\d+)?)\s*[话話集](?:\s*v(\d{1,3}))?/i
const EPISODE_TOKEN_PATTERN =
  /(?<![A-Za-z0-9])(?:EP|Episode)\s*[._ -]?\s*(\d{1,4}(?:\.\d+)?)(?:\s*v(\d{1,3}))?(?![A-Za-z0-9])/i
const DASH_EPISODE_PATTERN =
  /[-–—~]\s*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?(?![A-Za-z0-9.]|\s*(?:bit|bits|GB|GiB|MB|MiB|KB|KiB|TB|fps|kbps|Mbps)\b)/i
const STAR_NUMBER_PATTERN = /^(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?$/i
const STAR_GROUP_PATTERN = /^\s*([^[\]()★]{1,60}字幕[组組])\s*★/
const BRACKET_EPISODE_PATTERN =
  /^(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?(?:\(\d{1,4}\))?(?:[_\s-]+(.+))?$/

const DATE_PATTERN = /(?<!\d)((?:19|20)\d{2})([-./])(\d{1,2})\2(\d{1,2})(?!\d)/g
const YEAR_MONTH_PATTERN = /(?<!\d)((?:18|19|20)\d{2})\s*年\s*(1[0-2]|0?[1-9])\s*月/g
const COMPACT_DATE_PATTERN = /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)/g
const SIZE_PATTERN = /(?<![\d.])(\d+(?:\.\d+)?)\s*(GB|GiB|MB|MiB|TB)(?![A-Za-z])/gi
const RECRUIT_PATTERN = /字幕组招募|字幕組招募|招募|招新/g
const SEASONAL_PREFIX_PATTERN =
  /^\s*(?:★?\s*\d{1,2}\s*月新番\s*★?|★?\s*新番\s*★?)(?=$|[^\p{L}\p{N}])/iu
const SEASONAL_PREFIX_EXACT_PATTERN = /^(?:★?\s*\d{1,2}\s*月新番\s*★?|★?\s*新番\s*★?)$/i

const DIMENSION_PATTERN = /(?<![\dA-Za-z])(\d{3,4})\s*[xX×]\s*(\d{3,4})\s*[pP]?(?![\dA-Za-z])/g
const PROGRESSIVE_PATTERN = /(?<![\dA-Za-z])(\d{3,4})\s*[pP](?![\dA-Za-z])/g
const FOUR_K_PATTERN = /(?<![\dA-Za-z])4[kK](?![\dA-Za-z])/g
const VERSION_PATTERN = /(?<![A-Za-z0-9])v(\d{1,3})(?![A-Za-z0-9])/gi
const YEAR_PATTERN = /(?<!\d)((?:18|19|20)\d{2})(?!\d)/g
const YEAR_MONTH_EXACT_PATTERN = /^(?:18|19|20)\d{2}\s*年\s*(?:1[0-2]|0?[1-9])\s*月$/

const RESOLUTION_EXACT_PATTERN = /^(?:\d{3,4}[pP]|4[kK]|\d{3,4}\s*[xX×]\s*\d{3,4}\s*[pP]?)$/
const SXXE_EXACT_PATTERN = /^S\d{1,2}[ ._-]?E\d{1,4}(?:\.\d+)?(?:v\d{1,3})?$/i
const SEASON_EXACT_PATTERN =
  /^(?:第\s*[0-9零〇一二两三四五六七八九十百]{1,4}\s*[季期](?:\s*(?:前半|后半))?|Season\s*\d{1,2}|\d{1,2}(?:st|nd|rd|th)\s+Season|S\d{1,2})$/i
const EPISODE_MARKER_EXACT_PATTERN =
  /^(?:(?:EP|Episode)\s*[._ -]?\s*\d{1,4}(?:\.\d+)?(?:v\d{1,3})?|第\s*\d{1,4}(?:\.\d+)?\s*[话話集](?:v\d{1,3})?)$/i
const COMPOUND_EPISODE_EXACT_PATTERN = /^\d{1,4}(?:\.\d+)?(?:v\d{1,3})?\(\d{1,4}\)$/i
const RANGE_EXACT_PATTERN =
  /^(?:(?:全\s*\d{1,4}\s*[话話集])|(?:(?:EP|E)?\d{1,4}(?:\.\d+)?\s*[-~–—]\s*(?:EP|E)?\d{1,4}(?:\.\d+)?\s*[话話集]?))$/i
const MEDIA_EXACT_PATTERN =
  /^(?:movie|film|剧场版|劇場版|gekijouban|gekijōban|ova|oad|sp|special|特别篇|特別篇|番外篇|pv|cm|ncop|nced|op|ed)$/i
const MEDIA_COMPACT_EXACT_PATTERN =
  /^(?:(?:OVA|OAD|SP|PV|CM|NCOP|NCED|OP|ED)\d{1,4}(?:v\d{1,3})?|Special\d{1,4})$/i
const BATCH_EXACT_PATTERN = /^(?:complete|complete\s+batch|batch|collection|合集|全集|全话|全話)$/i
const SUBTITLE_EXACT_PATTERN =
  /^(?:简繁内封|简繁内嵌|简繁字幕|简\s*[/／|&+]\s*繁|简繁|繁體中文|繁体中文|简体中文|繁中|简中|内封|内嵌|多语字幕|multiple\s*subtitle|multi-?sub|chs|cht|gb|big5|sc|tc|tcsc|scjp|chs\s*[&+|]\s*cht)$/i
const CJK_SUBTITLE_TAG_PATTERN = /^[简簡繁日英中字幕体體双雙语語内內封嵌外挂掛多国國]+$/
const HASH_EXACT_PATTERN = /^[0-9A-Fa-f]{8,}$/
const SIZE_EXACT_PATTERN = /^\d+(?:\.\d+)?\s*(?:GB|GiB|MB|MiB|TB)$/i
const PURE_NUMERIC_PATTERN = /^[\d\s._\-–—~:/]+$/
const NUMERIC_TITLE_PATTERN = /^\d{1,4}(?:\.\d+)?[/:]\d{1,4}(?:\.\d+)?$/
const RESOLUTION_HEIGHTS = new Set([360, 480, 540, 576, 720, 1080, 1440, 2160])

const MEDIA_PRIORITY: Record<MediaType, number> = {
  movie: 8,
  oad: 7,
  ova: 7,
  special: 6,
  pv: 5,
  opening: 4,
  ending: 4,
  episode: 1,
  unknown: 0,
}

const KIND_PRIORITY: Record<ReleaseKind, number> = {
  collection: 3,
  batch: 2,
  range: 1,
  single: 0,
}

const TECHNICAL_TOKENS = new Set([
  'web',
  'webdl',
  'web-dl',
  'webrip',
  'dl',
  'bd',
  'bdrip',
  'bluray',
  'blu-ray',
  'hdtv',
  'dvd',
  'dvdrip',
  'uhd',
  'hevc',
  'avc',
  'x264',
  'x265',
  'h264',
  'h265',
  '10bit',
  '8bit',
  'hi10p',
  'ma10p',
  'vp9',
  'av1',
  'aac',
  'flac',
  'opus',
  'dts',
  'ac3',
  'eac3',
  'truehd',
  'mp3',
  'ddp',
  'ddp5.1',
  'mkv',
  'mp4',
  'avi',
  'm2ts',
  'ts',
  'webm',
  'mov',
  'flv',
  'rmvb',
  'wmv',
  'ogm',
  'm4v',
  'chs',
  'cht',
  'gb',
  'big5',
  'sc',
  'tc',
  'tcsc',
  'scjp',
  'multiple',
  'subtitle',
  'sub',
  'subs',
  'multi',
  'raw',
  'repack',
  'proper',
  'jpn',
  'jap',
  'eng',
  'dual',
  'audio',
  'baha',
  'b-global',
  'bglobal',
  'cr',
  'abema',
  'netflix',
  'amzn',
  'disney',
  'hulu',
])

interface ValueRule {
  pattern: RegExp
  value: string
}

const SOURCE_RULES: ValueRule[] = [
  { pattern: /(?<![A-Za-z0-9])WEB[-_. ]?DL(?![A-Za-z0-9])/i, value: 'WEB-DL' },
  { pattern: /(?<![A-Za-z0-9])WEB[-_. ]?Rip(?![A-Za-z0-9])/i, value: 'WEBRip' },
  { pattern: /(?<![A-Za-z0-9])BDRip(?![A-Za-z0-9])/i, value: 'BDRip' },
  { pattern: /(?<![A-Za-z0-9])Blu[-_. ]?Ray(?![A-Za-z0-9])/i, value: 'BluRay' },
  { pattern: /(?<![A-Za-z0-9])B-Global(?![A-Za-z0-9])/i, value: 'B-Global' },
  { pattern: /(?<![A-Za-z0-9])BGlobal(?![A-Za-z0-9])/i, value: 'B-Global' },
  { pattern: /(?<![A-Za-z0-9])Bahamut(?![A-Za-z0-9])/i, value: 'Baha' },
  { pattern: /(?<![A-Za-z0-9])Baha(?![A-Za-z0-9])/i, value: 'Baha' },
  { pattern: /(?<![A-Za-z0-9])HDTV(?![A-Za-z0-9])/i, value: 'HDTV' },
  { pattern: /(?<![A-Za-z0-9])DVDRip(?![A-Za-z0-9])/i, value: 'DVDRip' },
  { pattern: /(?<![A-Za-z0-9])DVD(?![A-Za-z0-9])/i, value: 'DVD' },
  { pattern: /(?<![A-Za-z0-9])BD(?![A-Za-z0-9])/i, value: 'BD' },
  { pattern: /(?<![A-Za-z0-9])WEB(?![A-Za-z0-9])/i, value: 'WEB' },
  { pattern: /(?<![A-Za-z0-9])Abema(?![A-Za-z0-9])/i, value: 'Abema' },
  { pattern: /(?<![A-Za-z0-9])Netflix(?![A-Za-z0-9])/i, value: 'Netflix' },
  { pattern: /(?<![A-Za-z0-9])AMZN(?![A-Za-z0-9])/i, value: 'AMZN' },
  { pattern: /(?<![A-Za-z0-9])Disney(?![A-Za-z0-9])/i, value: 'Disney' },
  { pattern: /(?<![A-Za-z0-9])Hulu(?![A-Za-z0-9])/i, value: 'Hulu' },
  { pattern: /(?<![A-Za-z0-9])CR(?![A-Za-z0-9])/i, value: 'CR' },
]

const CODEC_RULES: ValueRule[] = [
  { pattern: /(?<![A-Za-z0-9])HEVC(?![A-Za-z0-9])/i, value: 'HEVC' },
  { pattern: /(?<![A-Za-z0-9])H\.?265(?![A-Za-z0-9])/i, value: 'HEVC' },
  { pattern: /(?<![A-Za-z0-9])AVC(?![A-Za-z0-9])/i, value: 'AVC' },
  { pattern: /(?<![A-Za-z0-9])H\.?264(?![A-Za-z0-9])/i, value: 'AVC' },
  { pattern: /(?<![A-Za-z0-9])x265(?![A-Za-z0-9])/i, value: 'x265' },
  { pattern: /(?<![A-Za-z0-9])x264(?![A-Za-z0-9])/i, value: 'x264' },
  { pattern: /(?<![A-Za-z0-9])Hi10P(?![A-Za-z0-9])/i, value: 'Hi10P' },
  { pattern: /(?<![A-Za-z0-9])MA10P(?![A-Za-z0-9])/i, value: 'MA10P' },
  { pattern: /(?<![A-Za-z0-9])10bit(?![A-Za-z0-9])/i, value: '10bit' },
  { pattern: /(?<![A-Za-z0-9])8bit(?![A-Za-z0-9])/i, value: '8bit' },
  { pattern: /(?<![A-Za-z0-9])VP9(?![A-Za-z0-9])/i, value: 'VP9' },
  { pattern: /(?<![A-Za-z0-9])AV1(?![A-Za-z0-9])/i, value: 'AV1' },
]

const AUDIO_RULES: ValueRule[] = [
  { pattern: /(?<![A-Za-z0-9])DDP\s*5\.1(?![A-Za-z0-9])/i, value: 'DDP5.1' },
  { pattern: /(?<![A-Za-z0-9])DDP\s*2\.0(?![A-Za-z0-9])/i, value: 'DDP2.0' },
  { pattern: /(?<![A-Za-z0-9])DD\+\s*5\.1(?![A-Za-z0-9])/i, value: 'DDP5.1' },
  {
    pattern: /(?<![A-Za-z0-9])Dual[\s._-]+Audio(?![A-Za-z0-9])/i,
    value: 'Dual Audio',
  },
  { pattern: /(?<![A-Za-z0-9])EAC3(?![A-Za-z0-9])/i, value: 'EAC3' },
  { pattern: /(?<![A-Za-z0-9])TrueHD(?![A-Za-z0-9])/i, value: 'TrueHD' },
  { pattern: /(?<![A-Za-z0-9])FLAC(?![A-Za-z0-9])/i, value: 'FLAC' },
  { pattern: /(?<![A-Za-z0-9])Opus(?![A-Za-z0-9])/i, value: 'Opus' },
  { pattern: /(?<![A-Za-z0-9])AAC(?:\s*2\.0)?(?![A-Za-z0-9])/i, value: 'AAC' },
  { pattern: /(?<![A-Za-z0-9])DTS(?![A-Za-z0-9])/i, value: 'DTS' },
  { pattern: /(?<![A-Za-z0-9])AC3(?![A-Za-z0-9])/i, value: 'AC3' },
  { pattern: /(?<![A-Za-z0-9])MP3(?![A-Za-z0-9])/i, value: 'MP3' },
]

const CONTAINER_RULES: ValueRule[] = [
  { pattern: /(?<![A-Za-z0-9])M2TS(?![A-Za-z0-9])/i, value: 'M2TS' },
  { pattern: /(?<![A-Za-z0-9])MKV(?![A-Za-z0-9])/i, value: 'MKV' },
  { pattern: /(?<![A-Za-z0-9])MP4(?![A-Za-z0-9])/i, value: 'MP4' },
  { pattern: /(?<![A-Za-z0-9])M4V(?![A-Za-z0-9])/i, value: 'M4V' },
  { pattern: /(?<![A-Za-z0-9])WEBM(?![A-Za-z0-9])/i, value: 'WEBM' },
  { pattern: /(?<![A-Za-z0-9])AVI(?![A-Za-z0-9])/i, value: 'AVI' },
  { pattern: /(?<![A-Za-z0-9])MOV(?![A-Za-z0-9])/i, value: 'MOV' },
  { pattern: /(?<![A-Za-z0-9])WMV(?![A-Za-z0-9])/i, value: 'WMV' },
  { pattern: /(?<![A-Za-z0-9])FLV(?![A-Za-z0-9])/i, value: 'FLV' },
  { pattern: /(?<![A-Za-z0-9])RMVB(?![A-Za-z0-9])/i, value: 'RMVB' },
  { pattern: /(?<![A-Za-z0-9])OGM(?![A-Za-z0-9])/i, value: 'OGM' },
  { pattern: /(?<![A-Za-z0-9])TS(?![A-Za-z0-9])/i, value: 'TS' },
]

interface Chunk {
  text: string
  start: number
  end: number
  enclosed: boolean
  starDelimited: boolean
}

interface PositionedValue {
  value: string
  start: number
}

interface VisibleText {
  text: string
  positions: number[]
}

function withGlobal(pattern: RegExp): RegExp {
  return new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
  )
}

function isValidEpisode(value: number): boolean {
  if (!Number.isFinite(value) || value <= 0 || value > 9999) return false
  if (value >= 1900 && value <= 2099) return false
  return !RESOLUTION_HEIGHTS.has(Math.trunc(value))
}

function isValidSeason(value: number): boolean {
  return Number.isFinite(value) && value >= 1 && value <= 99
}

function isValidVersion(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

function isTechnicalToken(token: string): boolean {
  if (TECHNICAL_TOKENS.has(token)) return true
  if (/^\d{3,4}p$/i.test(token)) return true
  if (/^\d{3,4}x\d{3,4}$/i.test(token)) return true
  if (/^v\d{1,3}$/i.test(token)) return true
  if (/^(?:ova|oad|sp|pv|cm|ncop|nced|op|ed)\d{0,4}$/i.test(token)) return true
  return false
}

function isGroupHint(value: string): boolean {
  return (
    /(?:字幕[组組]|字幕|汉化|漢化|压制|壓制|译制|譯制|fansub|raws?|team|studio|group)/i.test(
      value,
    ) || /^[组組]$/.test(value)
  )
}

function isEditionLabel(value: string): boolean {
  const parts = value.split(/[&＆×+＋|/、,，\s]+/).filter(Boolean)
  if (parts.length === 0) return false
  return parts.every((part) => {
    if (/^(?:tv|web|bd|dvd|uhd|hd|fhd|4k)版?$/i.test(part)) return true
    return /^(?:完全无修|完全無修|无修|無修|未删减|未刪減|未修正|重制|重置|修复|修復|高码|高碼|收藏|典藏|独播|獨播|完整|完全|先行)版?$/i.test(
      part,
    )
  })
}

function isIgnorableMetadataChunk(value: string): boolean {
  const trimmed = value.trim()
  if (NUMERIC_TITLE_PATTERN.test(trimmed)) return false
  return isMetadataSegment(trimmed)
}

function isMetadataSegment(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  if (SEASONAL_PREFIX_EXACT_PATTERN.test(trimmed)) return true
  if (isEditionLabel(trimmed)) return true
  if (/^(?:18|19|20)\d{2}$/.test(trimmed)) return true
  if (YEAR_MONTH_EXACT_PATTERN.test(trimmed)) return true
  if (HASH_EXACT_PATTERN.test(trimmed)) return true
  if (SIZE_EXACT_PATTERN.test(trimmed)) return true
  if (/^v\d{1,3}$/i.test(trimmed)) return true
  if (RESOLUTION_EXACT_PATTERN.test(trimmed)) return true
  if (SXXE_EXACT_PATTERN.test(trimmed)) return true
  if (SEASON_EXACT_PATTERN.test(trimmed)) return true
  if (EPISODE_MARKER_EXACT_PATTERN.test(trimmed)) return true
  if (COMPOUND_EPISODE_EXACT_PATTERN.test(trimmed)) return true
  if (RANGE_EXACT_PATTERN.test(trimmed)) return true
  if (MEDIA_EXACT_PATTERN.test(trimmed)) return true
  if (MEDIA_COMPACT_EXACT_PATTERN.test(trimmed)) return true
  if (BATCH_EXACT_PATTERN.test(trimmed)) return true
  if (SUBTITLE_EXACT_PATTERN.test(trimmed)) return true
  if (CJK_SUBTITLE_TAG_PATTERN.test(trimmed)) return true
  if (PURE_NUMERIC_PATTERN.test(trimmed)) return true

  const tokens = trimmed
    .toLowerCase()
    .split(/[^a-z0-9+.-]+/)
    .filter(Boolean)
  return tokens.length > 0 && tokens.every(isTechnicalToken)
}

function trimRange(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } | null {
  let left = start
  let right = end
  while (left < right && /\s/.test(text[left])) left += 1
  while (right > left && /\s/.test(text[right - 1])) right -= 1
  return right > left ? { start: left, end: right } : null
}

function buildChunks(text: string, segments: ReleaseSegment[]): Chunk[] {
  const chunks: Chunk[] = []

  for (const segment of segments) {
    if (segment.enclosed) {
      const range = trimRange(text, segment.innerStart, segment.innerEnd)
      if (!range) continue
      chunks.push({
        text: text.slice(range.start, range.end),
        start: range.start,
        end: range.end,
        enclosed: true,
        starDelimited: false,
      })
      continue
    }

    const starDelimited = segment.text.includes('★')
    let partStart = segment.start
    for (let index = segment.start; index <= segment.end; index += 1) {
      if (index !== segment.end && text[index] !== '★') continue
      const range = trimRange(text, partStart, index)
      if (range) {
        chunks.push({
          text: text.slice(range.start, range.end),
          start: range.start,
          end: range.end,
          enclosed: false,
          starDelimited,
        })
      }
      partStart = index + 1
    }
  }

  return chunks
}

function mediaFromExact(value: string): MediaType | null {
  const lower = value.trim().toLowerCase()
  if (
    lower === 'movie' ||
    lower === 'film' ||
    lower === '剧场版' ||
    lower === '劇場版' ||
    lower === 'gekijouban' ||
    lower === 'gekijōban'
  ) {
    return 'movie'
  }
  if (lower === 'ova') return 'ova'
  if (lower === 'oad') return 'oad'
  if (
    lower === 'sp' ||
    lower === 'special' ||
    lower === '特别篇' ||
    lower === '特別篇' ||
    lower === '番外篇'
  ) {
    return 'special'
  }
  if (lower === 'pv' || lower === 'cm') return 'pv'
  if (lower === 'ncop' || lower === 'op') return 'opening'
  if (lower === 'nced' || lower === 'ed') return 'ending'
  return null
}

function cleanTitlePiece(value: string): string {
  return value
    .replace(/[[\](){}]/g, ' ')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—~:：,，.。;；★|/\\"'“”‘’《》「」『』]+/, '')
    .replace(/[\s\-–—~:：,，.。;；★|/\\"'“”‘’《》「」『』]+$/, '')
    .trim()
}

type ScriptRun = 'cjk' | 'latin'

function classifyToken(token: string): ScriptRun | 'neutral' {
  if (KANA_CHARS.test(token) || HAN_CHARS.test(token)) return 'cjk'
  if (LATIN_LETTERS.test(token)) return 'latin'
  return 'neutral'
}

function scriptAt(value: string | undefined): ScriptRun | null {
  if (!value) return null
  if (KANA_CHARS.test(value) || HAN_CHARS.test(value)) return 'cjk'
  if (LATIN_LETTERS.test(value)) return 'latin'
  return null
}

function titleLanguage(value: string): 'en' | 'zh' | 'ja' {
  if (KANA_CHARS.test(value)) return 'ja'
  if (HAN_CHARS.test(value)) return 'zh'
  return 'en'
}

function isCjkChar(char: string): boolean {
  return KANA_CHARS.test(char) || HAN_CHARS.test(char)
}

function isLatinChar(char: string): boolean {
  return LATIN_LETTERS.test(char)
}

/**
 * Classifies the script run immediately beside a slash, ignoring punctuation
 * and whitespace but stopping at numbers so numeric fragments stay whole.
 */
function boundaryLanguage(
  text: string,
  slashIndex: number,
  direction: -1 | 1,
): 'en' | 'zh' | 'ja' | null {
  let index = slashIndex + direction
  while (index >= 0 && index < text.length) {
    const char = text[index] ?? ''
    if (isCjkChar(char) || isLatinChar(char)) break
    if (/\d/.test(char)) return null
    index += direction
  }
  if (index < 0 || index >= text.length) return null

  const cjk = isCjkChar(text[index] ?? '')
  const chars: string[] = []
  while (index >= 0 && index < text.length) {
    const char = text[index] ?? ''
    if (cjk ? !isCjkChar(char) : !isLatinChar(char)) break
    chars.push(char)
    index += direction
  }
  if (!cjk) return 'en'
  return chars.some((char) => KANA_CHARS.test(char)) ? 'ja' : 'zh'
}

/**
 * Splits bare-slash alias boundaries only when the script runs immediately on
 * each side differ. Same-script slashes such as `Fate/Zero` and numeric
 * fragments such as `22/7` stay whole, and `Fate/Zero 中文标题` is not split at
 * the slash. Later differing slashes on the right are split as well.
 */
function splitBareSlashTitle(part: string): string[] {
  if (!part.includes('/')) return [part]

  const pieces: string[] = []
  let cursor = 0
  while (cursor < part.length) {
    let splitIndex = -1
    for (let index = cursor; index < part.length; index += 1) {
      if (part[index] !== '/') continue
      const leftLanguage = boundaryLanguage(part, index, -1)
      const rightLanguage = boundaryLanguage(part, index, 1)
      if (!leftLanguage || !rightLanguage || leftLanguage === rightLanguage) continue
      const left = part.slice(cursor, index).trim()
      const right = part.slice(index + 1).trim()
      if (!left || !right) continue
      splitIndex = index
      break
    }
    if (splitIndex === -1) {
      const rest = part.slice(cursor).trim()
      if (rest) pieces.push(rest)
      break
    }
    pieces.push(part.slice(cursor, splitIndex).trim())
    cursor = splitIndex + 1
  }
  return pieces.length > 0 ? pieces : [part]
}

/**
 * Splits `青之芦苇_Ao Ashi` into its explicit CJK and Latin title fragments.
 * Only an underscore whose immediate neighbours classify to different scripts
 * is a language boundary; `Koori_no_Jouheki` must stay one Latin fragment.
 */
function splitUnderscoreTitle(part: string): string[] | null {
  for (let index = 0; index < part.length; index += 1) {
    if (part[index] !== '_') continue
    const leftKind = scriptAt(part[index - 1])
    const rightKind = scriptAt(part[index + 1])
    if (!leftKind || !rightKind || leftKind === rightKind) continue
    const left = part.slice(0, index).trim()
    const right = part.slice(index + 1).trim()
    if (!left || !right) continue
    return [left, right]
  }
  return null
}

function splitScriptRuns(part: string): string[] {
  const underscoreSplit = splitUnderscoreTitle(part)
  if (underscoreSplit) return underscoreSplit

  const tokens = part.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []

  const runs: Array<{ kind: ScriptRun; tokens: string[] }> = []
  let pending: string[] = []

  for (const token of tokens) {
    const kind = classifyToken(token)
    if (kind === 'neutral') {
      if (runs.length > 0) runs[runs.length - 1].tokens.push(token)
      else pending.push(token)
      continue
    }

    const last = runs[runs.length - 1]
    if (last && last.kind === kind) {
      last.tokens.push(...pending, token)
      pending = []
    } else {
      runs.push({ kind, tokens: [...pending, token] })
      pending = []
    }
  }

  if (pending.length > 0) {
    if (runs.length === 0) return [part]
    runs[runs.length - 1].tokens.push(...pending)
  }

  if (runs.length === 2 && runs[0].kind !== runs[1].kind) {
    return [runs[0].tokens.join(' '), runs[1].tokens.join(' ')]
  }
  return [part]
}

class ReleaseParser {
  private readonly raw: string
  private readonly text: string
  private readonly consumed: Uint8Array
  private readonly segments: ReleaseSegment[]
  private readonly chunks: Chunk[]
  private readonly evidence: string[] = []

  private group: string | null = null
  private season: number | null = null
  private seasonRaw: string | null = null
  private episode: number | null = null
  private episodeEnd: number | null = null
  private episodeTitle: string | null = null
  private mediaType: MediaType | null = null
  private releaseKind: ReleaseKind = 'single'
  private resolution: string | null = null
  private source: string | null = null
  private subtitle: string | null = null
  private codecEntries: PositionedValue[] = []
  private audioEntries: PositionedValue[] = []
  private container: string | null = null
  private version: number | null = null
  private year: number | null = null
  private tagEntries: PositionedValue[] = []

  constructor(raw: string) {
    this.raw = raw
    const normalized = normalizeReleaseText(raw)
    this.text = normalized.slice(0, MAX_SCAN_LENGTH)
    this.consumed = new Uint8Array(this.text.length)
    this.segments = scanReleaseSegments(this.text)
    this.chunks = buildChunks(this.text, this.segments)
  }

  run(fallbackTitle?: string): ParsedRelease | null {
    if (this.text.length > 0) {
      this.detectGroup()
      this.consumeDateTags()
      this.detectSeasonAndEpisode()
      this.detectMedia()
      this.consumeTechnical()
      this.consumeOtherTags()
      this.consumeYear()
      this.detectBatch()
      this.detectDashEpisode()
      this.consumeTrailingEpisode()
    }

    const titles = this.extractTitles(fallbackTitle)
    if (!titles) return null

    const mediaType =
      this.mediaType ?? (this.episode != null || this.episodeEnd != null ? 'episode' : 'unknown')
    const releaseKind =
      this.releaseKind === 'single' && this.episodeEnd != null ? 'range' : this.releaseKind

    return {
      raw: this.raw,
      titleEn: titles.en,
      titleZh: titles.zh,
      titleJa: titles.ja,
      group: this.group,
      season: this.season,
      seasonRaw: this.seasonRaw,
      episode: this.episode,
      episodeEnd: this.episodeEnd,
      episodeTitle: this.episodeTitle,
      mediaType,
      releaseKind,
      resolution: this.resolution,
      source: this.source,
      subtitle: this.subtitle,
      codecs: this.sortValues(this.codecEntries),
      audio: this.sortValues(this.audioEntries),
      container: this.container,
      version: this.version,
      year: this.year,
      tags: this.sortValues(this.tagEntries),
      evidence: [...this.evidence],
    }
  }

  private sortValues(entries: PositionedValue[]): string[] {
    const seen = new Set<string>()
    const result: string[] = []
    for (const entry of [...entries].sort((left, right) => left.start - right.start)) {
      if (seen.has(entry.value)) continue
      seen.add(entry.value)
      result.push(entry.value)
    }
    return result
  }

  private consume(start: number, end: number): void {
    const left = Math.max(0, start)
    const right = Math.min(this.consumed.length, end)
    for (let index = left; index < right; index += 1) this.consumed[index] = 1
  }

  private anyConsumed(start: number, end: number): boolean {
    const left = Math.max(0, start)
    const right = Math.min(this.consumed.length, end)
    for (let index = left; index < right; index += 1) {
      if (this.consumed[index] === 1) return true
    }
    return false
  }

  private isChunkConsumed(chunk: Chunk): boolean {
    return this.anyConsumed(chunk.start, chunk.end)
  }

  private forEachAvailable(pattern: RegExp, handler: (match: RegExpExecArray) => void): void {
    const regex = withGlobal(pattern)
    let match: RegExpExecArray | null
    while ((match = regex.exec(this.text)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1
        continue
      }
      if (!this.anyConsumed(match.index, match.index + match[0].length)) {
        handler(match)
      }
    }
  }

  private setSeason(value: number, raw: string, evidence: string): void {
    if (!isValidSeason(value)) return
    if (this.season != null) {
      if (this.season !== value) this.evidence.push(`season:conflict-${evidence}`)
      return
    }
    this.season = value
    this.seasonRaw = raw
    this.evidence.push(`season:${evidence}`)
  }

  private setVersion(value: number, evidence: string): void {
    if (!isValidVersion(value) || this.version != null) return
    this.version = value
    this.evidence.push(`version:${evidence}`)
  }

  private setEpisode(value: number, evidence: string, version?: number): void {
    if (!isValidEpisode(value)) return
    if (this.episode == null) {
      this.episode = value
      this.evidence.push(`episode:${evidence}`)
    } else if (this.episode !== value) {
      this.evidence.push(`episode:conflict-${evidence}`)
    }
    if (version != null) this.setVersion(version, evidence)
  }

  private setMedia(type: MediaType, evidence: string): void {
    if (this.mediaType != null && MEDIA_PRIORITY[this.mediaType] >= MEDIA_PRIORITY[type]) {
      return
    }
    this.mediaType = type
    this.evidence.push(`media:${evidence}`)
  }

  private setReleaseKind(kind: ReleaseKind, evidence: string): void {
    if (KIND_PRIORITY[kind] < KIND_PRIORITY[this.releaseKind]) return
    if (kind === this.releaseKind) return
    this.releaseKind = kind
    this.evidence.push(`release:${evidence}`)
  }

  private applyRange(start: number, end: number, evidence: string, version?: number): void {
    if (!isValidEpisode(start) || !isValidEpisode(end) || end <= start) return
    if (this.episode != null || this.episodeEnd != null) {
      this.evidence.push(`range:ignored-${evidence}`)
      return
    }
    this.episode = start
    this.episodeEnd = end
    this.evidence.push(`episode:${evidence}`)
    this.evidence.push(`episodeEnd:${end}`)
    this.setReleaseKind('range', evidence)
    if (version != null) this.setVersion(version, evidence)
  }

  private detectGroup(): void {
    const starPrefix = STAR_GROUP_PATTERN.exec(this.text)
    if (starPrefix) {
      this.group = starPrefix[1].trim().slice(0, MAX_GROUP_LENGTH)
      this.consume(0, starPrefix[0].length)
      this.evidence.push('group:star-prefix')
      return
    }

    let first: ReleaseSegment | null = null
    for (const segment of this.segments) {
      if (!segment.enclosed) {
        if (!MEANINGFUL_CHARS.test(segment.text)) continue
        const star = STAR_GROUP_PATTERN.exec(segment.text)
        if (star) {
          this.group = star[1].trim().slice(0, MAX_GROUP_LENGTH)
          this.consume(segment.start, segment.start + star[0].length)
          this.evidence.push('group:star-prefix')
          return
        }
        return
      }
      if (isMetadataSegment(segment.text)) continue
      first = segment
      break
    }
    if (!first) return

    const candidate = first.text.trim()
    if (!candidate || candidate.length > MAX_GROUP_LENGTH) return
    if (!MEANINGFUL_CHARS.test(candidate)) return
    if (
      !this.hasContentAfter(first) &&
      !(isGroupHint(candidate) && this.hasAnyContentAfter(first))
    ) {
      return
    }

    this.group = candidate
    this.consume(first.innerStart, first.innerEnd)
    this.evidence.push('group:bracket')
  }

  private hasAnyContentAfter(first: ReleaseSegment): boolean {
    const firstIndex = this.segments.indexOf(first)
    for (let index = firstIndex + 1; index < this.segments.length; index += 1) {
      if (this.segments[index].text.trim().length > 0) return true
    }
    return false
  }

  private hasContentAfter(first: ReleaseSegment): boolean {
    const firstIndex = this.segments.indexOf(first)
    for (let index = firstIndex + 1; index < this.segments.length; index += 1) {
      const segment = this.segments[index]
      if (segment.enclosed) {
        if (!isMetadataSegment(segment.text)) return true
      } else if (/[A-Za-z\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(segment.text)) {
        return true
      }
    }
    return false
  }

  private consumeDateTags(): void {
    this.forEachAvailable(DATE_PATTERN, (match) => {
      const month = Number(match[3])
      const day = Number(match[4])
      if (month < 1 || month > 12 || day < 1 || day > 31) return
      this.consume(match.index, match.index + match[0].length)
      this.tagEntries.push({ value: match[0], start: match.index })
      this.evidence.push('tag:date')
    })

    this.forEachAvailable(COMPACT_DATE_PATTERN, (match) => {
      const month = Number(match[2])
      const day = Number(match[3])
      if (month < 1 || month > 12 || day < 1 || day > 31) return
      this.consume(match.index, match.index + match[0].length)
      this.tagEntries.push({ value: match[0], start: match.index })
      this.evidence.push('tag:date')
    })

    this.forEachAvailable(YEAR_MONTH_PATTERN, (match) => {
      this.consume(match.index, match.index + match[0].length)
      this.tagEntries.push({ value: match[0], start: match.index })
      this.evidence.push('tag:date')
    })
  }

  private detectSeasonAndEpisode(): void {
    this.forEachAvailable(SXXE_PATTERN, (match) => {
      const season = Number(match[1])
      const episode = Number(match[2])
      if (!isValidSeason(season) || !isValidEpisode(episode)) return
      this.consume(match.index, match.index + match[0].length)
      this.setSeason(season, `S${match[1]}`, 'sxxe')
      this.setEpisode(episode, 'sxxe', match[3] != null ? Number(match[3]) : undefined)
    })

    this.forEachAvailable(SEASON_EPISODE_WORD_PATTERN, (match) => {
      const season = Number(match[1])
      const episode = Number(match[2])
      if (!isValidSeason(season) || !isValidEpisode(episode)) return
      this.consume(match.index, match.index + match[0].length)
      this.setSeason(season, `Season ${match[1]}`, 'season-episode')
      this.setEpisode(episode, 'season-episode', match[3] != null ? Number(match[3]) : undefined)
    })

    this.forEachAvailable(SEASON_EPISODE_DASH_PATTERN, (match) => {
      const season = Number(match[1])
      const episode = Number(match[2])
      if (!isValidSeason(season) || !isValidEpisode(episode)) return
      this.consume(match.index, match.index + match[0].length)
      this.setSeason(season, `Season ${match[1]}`, 'season-episode')
      this.setEpisode(episode, 'season-episode', match[3] != null ? Number(match[3]) : undefined)
    })

    this.forEachAvailable(CHINESE_SEASON_PATTERN, (match) => {
      const season = parseChineseNumber(match[1] ?? '')
      if (season == null || !isValidSeason(season)) return
      this.consume(match.index, match.index + match[0].length)
      const seasonRaw = match[0].replace(/\s*(?:前半|后半)$/, '').trim()
      this.setSeason(season, seasonRaw, 'chinese-season')
    })

    this.forEachAvailable(ORDINAL_SEASON_PATTERN, (match) => {
      const season = Number(match[1])
      if (!isValidSeason(season)) return
      this.consume(match.index, match.index + match[0].length)
      this.setSeason(season, match[0].trim(), 'ordinal-season')
    })

    this.forEachAvailable(NAMED_SEASON_PATTERN, (match) => {
      const season = Number(match[1])
      if (!isValidSeason(season)) return
      this.consume(match.index, match.index + match[0].length)
      this.setSeason(season, `Season ${match[1]}`, 'named-season')
    })

    this.forEachAvailable(SHORT_SEASON_PATTERN, (match) => {
      const season = Number(match[1])
      if (!isValidSeason(season)) return
      this.consume(match.index, match.index + match[0].length)
      this.setSeason(season, `S${match[1]}`, 'short-season')
    })

    this.forEachAvailable(ALL_EPISODES_PATTERN, (match) => {
      const end = Number(match[1])
      if (!isValidEpisode(end) || end <= 1) return
      this.consume(match.index, match.index + match[0].length)
      this.applyRange(1, end, 'all-episodes')
    })

    this.forEachAvailable(EP_RANGE_PATTERN, (match) => {
      const start = Number(match[1])
      const end = Number(match[2])
      if (!isValidEpisode(start) || !isValidEpisode(end) || end <= start) return
      this.consume(match.index, match.index + match[0].length)
      this.applyRange(start, end, 'ep-range', match[3] != null ? Number(match[3]) : undefined)
    })

    this.forEachAvailable(RANGE_PATTERN, (match) => {
      const start = Number(match[1])
      const end = Number(match[2])
      if (!isValidEpisode(start) || !isValidEpisode(end) || end <= start) return
      this.consume(match.index, match.index + match[0].length)
      this.applyRange(start, end, 'range', match[3] != null ? Number(match[3]) : undefined)
    })

    this.forEachAvailable(CHINESE_EPISODE_PATTERN, (match) => {
      const episode = Number(match[1])
      if (!isValidEpisode(episode)) return
      this.consume(match.index, match.index + match[0].length)
      this.setEpisode(episode, 'chinese-episode', match[2] != null ? Number(match[2]) : undefined)
    })

    this.forEachAvailable(EPISODE_TOKEN_PATTERN, (match) => {
      const episode = Number(match[1])
      if (!isValidEpisode(episode)) return
      this.consume(match.index, match.index + match[0].length)
      this.setEpisode(episode, 'episode-token', match[2] != null ? Number(match[2]) : undefined)
    })

    for (const chunk of this.chunks) {
      if (!chunk.starDelimited || chunk.enclosed || this.isChunkConsumed(chunk)) continue
      const match = STAR_NUMBER_PATTERN.exec(chunk.text)
      if (!match) continue
      const episode = Number(match[1])
      if (!isValidEpisode(episode)) continue
      this.consume(chunk.start, chunk.end)
      this.setEpisode(episode, 'star-number', match[2] != null ? Number(match[2]) : undefined)
    }

    for (const chunk of this.chunks) {
      if (!chunk.enclosed || this.isChunkConsumed(chunk)) continue
      if (RANGE_EXACT_PATTERN.test(chunk.text)) continue
      const match = BRACKET_EPISODE_PATTERN.exec(chunk.text)
      if (!match) continue
      const episode = Number(match[1])
      if (!isValidEpisode(episode)) continue
      const episodeTitle = match[3] ? cleanTitlePiece(match[3]) : null
      this.consume(chunk.start, chunk.end)
      this.setEpisode(episode, 'bracket-episode', match[2] != null ? Number(match[2]) : undefined)
      if (episodeTitle && this.episode === episode && this.episodeTitle == null) {
        this.episodeTitle = episodeTitle.slice(0, MAX_TITLE_LENGTH)
        this.evidence.push('episodeTitle:bracket')
      }
    }
  }

  private detectMedia(): void {
    for (const chunk of this.chunks) {
      if (!chunk.enclosed || this.isChunkConsumed(chunk)) continue
      const type = mediaFromExact(chunk.text)
      if (!type) continue
      this.consume(chunk.start, chunk.end)
      this.setMedia(type, 'bracket')
    }

    const visible = this.visibleText()
    const cjkMovie =
      /^\s*(?:剧场版|劇場版)(?=$|[\s[\]()★:：\-–—~]|[\u3400-\u4dbf\u4e00-\u9fff])|^\s*(?:Gekijouban|Gekijōban)(?=$|[\s[\]()★:：\-–—~])/i.exec(
        visible.text,
      )
    if (cjkMovie) {
      const marker = cjkMovie[0].trim()
      const markerOffset = cjkMovie[0].indexOf(marker)
      this.consumeVisible(visible, markerOffset, marker.length)
      this.setMedia('movie', 'movie-prefix')
    }

    const moviePrefix = /^\s*Movie(?=$|[\s:：])/i.exec(visible.text)
    if (moviePrefix && this.episode == null && !this.hasTrailingEpisodeAtEnd()) {
      const marker = moviePrefix[0].trim()
      const markerOffset = moviePrefix[0].indexOf(marker)
      this.consumeVisible(visible, markerOffset, marker.length)
      this.setMedia('movie', 'movie-prefix')
    }

    this.forEachAvailable(
      /(?<![A-Za-z0-9])(NCOP|NCED)(?:[\s._-]*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?)?(?![A-Za-z0-9])/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia(match[1].toUpperCase() === 'NCOP' ? 'opening' : 'ending', 'nc')
      },
    )

    this.forEachAvailable(
      /(?<![A-Za-z0-9])(OVA|OAD)(?:[\s._-]*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?)?(?![A-Za-z0-9])/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia(match[1].toUpperCase() === 'OVA' ? 'ova' : 'oad', 'ova')
        const episode = match[2] != null ? Number(match[2]) : null
        if (episode != null && isValidEpisode(episode)) {
          this.setEpisode(episode, 'ova', match[3] != null ? Number(match[3]) : undefined)
        }
      },
    )

    this.forEachAvailable(
      /(?<![A-Za-z0-9])SP(?:[\s._-]*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?)?(?![A-Za-z0-9])/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia('special', 'sp')
        const episode = match[1] != null ? Number(match[1]) : null
        if (episode != null && isValidEpisode(episode)) {
          this.setEpisode(episode, 'sp', match[2] != null ? Number(match[2]) : undefined)
        }
      },
    )

    this.forEachAvailable(
      /(?<![A-Za-z0-9])Special\s*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?(?![A-Za-z0-9])/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia('special', 'special')
        const episode = Number(match[1])
        if (isValidEpisode(episode)) {
          this.setEpisode(episode, 'special', match[2] != null ? Number(match[2]) : undefined)
        }
      },
    )

    this.forEachAvailable(
      /(特别篇|特別篇|番外篇)(?:[\s._-]*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?)?/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia('special', 'special-cjk')
        const episode = match[2] != null ? Number(match[2]) : null
        if (episode != null && isValidEpisode(episode)) {
          this.setEpisode(episode, 'special-cjk', match[3] != null ? Number(match[3]) : undefined)
        }
      },
    )

    this.forEachAvailable(
      /(?<![A-Za-z0-9])(PV|CM)(?:[\s._-]*(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?)?(?![A-Za-z0-9])/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia('pv', 'pv')
      },
    )

    this.forEachAvailable(
      /(?<![A-Za-z0-9])(OP|ED)(\d{1,3})(?:v(\d{1,3}))?(?![A-Za-z0-9])/i,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.setMedia(match[1].toUpperCase() === 'OP' ? 'opening' : 'ending', 'op-ed')
      },
    )

    this.forEachAvailable(/(?<![A-Za-z0-9])(OP|ED)(?![A-Za-z0-9])/g, (match) => {
      this.consume(match.index, match.index + match[0].length)
      this.setMedia(match[1] === 'OP' ? 'opening' : 'ending', 'op-ed')
    })

    for (const chunk of this.chunks) {
      if (chunk.enclosed || !chunk.starDelimited || this.isChunkConsumed(chunk)) continue
      const type = mediaFromExact(chunk.text)
      if (!type) continue
      this.consume(chunk.start, chunk.end)
      this.setMedia(type, 'star')
    }
  }

  private consumeTechnical(): void {
    const resolutionCandidates: PositionedValue[] = []

    this.forEachAvailable(DIMENSION_PATTERN, (match) => {
      const height = Number(match[2])
      if (!Number.isFinite(height)) return
      this.consume(match.index, match.index + match[0].length)
      const canonical = height >= 2000 ? 2160 : height
      resolutionCandidates.push({ value: `${canonical}p`, start: match.index })
      this.evidence.push('resolution:dimension')
    })

    this.forEachAvailable(PROGRESSIVE_PATTERN, (match) => {
      const height = Number(match[1])
      if (!Number.isFinite(height)) return
      this.consume(match.index, match.index + match[0].length)
      resolutionCandidates.push({ value: `${height}p`, start: match.index })
      this.evidence.push('resolution:progressive')
    })

    this.forEachAvailable(FOUR_K_PATTERN, (match) => {
      this.consume(match.index, match.index + match[0].length)
      resolutionCandidates.push({ value: '4K', start: match.index })
      this.evidence.push('resolution:4k')
    })

    if (resolutionCandidates.length > 0) {
      const [first] = resolutionCandidates.sort((left, right) => left.start - right.start)
      this.resolution = first.value
    }

    const sourceCandidates: PositionedValue[] = []
    for (const rule of SOURCE_RULES) {
      this.forEachAvailable(rule.pattern, (match) => {
        this.consume(match.index, match.index + match[0].length)
        sourceCandidates.push({ value: rule.value, start: match.index })
      })
    }
    if (sourceCandidates.length > 0) {
      const [first] = sourceCandidates.sort((left, right) => left.start - right.start)
      this.source = first.value
      this.evidence.push(`source:${first.value}`)
    }

    this.consumeSubtitle()
    this.consumeValueRules(CODEC_RULES, this.codecEntries, 'codec')
    this.consumeValueRules(AUDIO_RULES, this.audioEntries, 'audio')
    const containerEntries: PositionedValue[] = []
    this.consumeValueRules(CONTAINER_RULES, containerEntries, 'container')
    if (containerEntries.length > 0) {
      const [first] = containerEntries.sort((left, right) => left.start - right.start)
      this.container = first.value
    }

    this.forEachAvailable(VERSION_PATTERN, (match) => {
      const version = Number(match[1])
      if (!isValidVersion(version)) return
      this.consume(match.index, match.index + match[0].length)
      this.setVersion(version, 'marker')
    })
  }

  private consumeValueRules(
    rules: ValueRule[],
    entries: PositionedValue[],
    evidence: string,
  ): void {
    for (const rule of rules) {
      this.forEachAvailable(rule.pattern, (match) => {
        this.consume(match.index, match.index + match[0].length)
        entries.push({ value: rule.value, start: match.index })
        this.evidence.push(`${evidence}:${rule.value}`)
      })
    }
  }

  private consumeSubtitle(): void {
    let chs = false
    let cht = false
    let multi = false
    let phrase: string | null = null
    let muxed: string | null = null
    let cjkTag: string | null = null

    const scan = (pattern: RegExp, handler: (match: RegExpExecArray) => void): void => {
      this.forEachAvailable(pattern, (match) => {
        this.consume(match.index, match.index + match[0].length)
        handler(match)
        this.evidence.push('subtitle')
      })
    }

    scan(/简繁内封/i, () => {
      if (!phrase) phrase = '简繁内封'
    })
    scan(/简繁内嵌/i, () => {
      if (!phrase) phrase = '简繁内嵌'
    })
    scan(/简繁字幕/i, () => {
      chs = true
      cht = true
    })
    scan(/简\s*[/／|&+]\s*繁(?:字幕)?/i, () => {
      chs = true
      cht = true
    })
    scan(/简繁/i, () => {
      chs = true
      cht = true
    })
    scan(/繁體中文|繁体中文/i, () => {
      cht = true
    })
    scan(/简体中文/i, () => {
      chs = true
    })
    scan(/繁中/i, () => {
      cht = true
    })
    scan(/简中/i, () => {
      chs = true
    })
    scan(/多语字幕/i, () => {
      multi = true
    })
    scan(/Multiple\s*Subtitle|Multi-?Sub/i, () => {
      multi = true
    })
    scan(/CHS\s*[&+|]\s*CHT/i, () => {
      chs = true
      cht = true
    })
    scan(/(?<![A-Za-z0-9])(?:CHS|GB|SC)(?![A-Za-z0-9])/i, () => {
      chs = true
    })
    scan(/(?<![A-Za-z0-9])(?:CHT|Big5|TC)(?![A-Za-z0-9])/i, () => {
      cht = true
    })
    scan(/(?<![A-Za-z0-9])(?:TCSC|SCJP)(?![A-Za-z0-9])/i, () => {
      chs = true
      cht = true
    })
    scan(/内封/i, () => {
      if (!muxed) muxed = '内封'
    })
    scan(/内嵌/i, () => {
      if (!muxed) muxed = '内嵌'
    })

    // A bracketed chunk that is entirely CJK subtitle language words, such as
    // `繁日双语`, is a subtitle tag rather than part of the title.
    for (const chunk of this.chunks) {
      if (!chunk.enclosed) continue
      let residual = ''
      for (let index = chunk.start; index < chunk.end; index += 1) {
        if (this.consumed[index] === 0) residual += this.text[index]
      }
      const tag = residual.trim()
      if (!tag || !CJK_SUBTITLE_TAG_PATTERN.test(tag)) continue
      this.consume(chunk.start, chunk.end)
      cjkTag = tag
      this.evidence.push('subtitle')
      break
    }

    if (cjkTag) this.subtitle = cjkTag
    else if (phrase) this.subtitle = phrase
    else if (multi) this.subtitle = 'Multi'
    else if (chs && cht) this.subtitle = '简繁'
    else if (chs) this.subtitle = 'CHS'
    else if (cht) this.subtitle = 'CHT'
    else if (muxed) this.subtitle = muxed
  }

  private consumeOtherTags(): void {
    this.forEachAvailable(SIZE_PATTERN, (match) => {
      this.consume(match.index, match.index + match[0].length)
      this.tagEntries.push({ value: match[0].trim(), start: match.index })
      this.evidence.push('tag:size')
    })

    for (const chunk of this.chunks) {
      if (this.isChunkConsumed(chunk)) continue
      if (!HASH_EXACT_PATTERN.test(chunk.text)) continue
      if (!chunk.enclosed && !chunk.starDelimited) continue
      this.consume(chunk.start, chunk.end)
      this.tagEntries.push({ value: chunk.text, start: chunk.start })
      this.evidence.push('tag:hash')
    }

    this.forEachAvailable(RECRUIT_PATTERN, (match) => {
      this.consume(match.index, match.index + match[0].length)
      this.tagEntries.push({ value: match[0], start: match.index })
      this.evidence.push('tag:recruit')
    })

    for (const chunk of this.chunks) {
      if (this.isChunkConsumed(chunk)) continue
      const match = SEASONAL_PREFIX_PATTERN.exec(chunk.text)
      if (!match) continue
      const value = match[0].replace(/★/g, '').trim()
      if (!value) continue
      this.consume(chunk.start, chunk.start + match[0].length)
      this.tagEntries.push({ value, start: chunk.start })
      this.evidence.push('tag:seasonal-prefix')
    }

    this.forEachAvailable(
      /(?<![A-Za-z0-9])(?:SRT|ASS|PGS|VTT)\s*[x×]\s*\d{1,2}(?![A-Za-z0-9])/gi,
      (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.evidence.push('subtitle-format')
      },
    )
  }

  private consumeYear(): void {
    this.forEachAvailable(YEAR_PATTERN, (match) => {
      const year = Number(match[1])
      if (year < 1800 || year > 2199) return
      const before = this.text.slice(0, match.index).trimEnd()
      const after = this.text.slice(match.index + match[0].length).trimStart()
      if (/^[xX×]\s*\d{3,4}/.test(after)) return
      if (/[xX×]$/.test(before)) return
      this.consume(match.index, match.index + match[0].length)
      if (this.year == null) {
        this.year = year
        this.evidence.push('year')
      }
    })
  }

  private detectBatch(): void {
    this.forEachAvailable(/(?:合集|全集|全话|全話)/i, (match) => {
      this.consume(match.index, match.index + match[0].length)
      this.setReleaseKind('collection', 'collection-cjk')
    })

    this.forEachAvailable(/(?<![A-Za-z0-9])Collection(?![A-Za-z0-9])/i, (match) => {
      this.consume(match.index, match.index + match[0].length)
      this.setReleaseKind('collection', 'collection')
    })

    this.forEachAvailable(/(?<![A-Za-z0-9])(Complete|Batch)(?![A-Za-z0-9])/i, (match) => {
      const token = match[1].toLowerCase()
      if (token === 'batch') {
        this.consume(match.index, match.index + match[0].length)
        this.setReleaseKind('batch', 'batch')
        return
      }

      const end = match.index + match[0].length
      const insideBracket = this.isInsideEnclosed(match.index, end)
      const next = this.unconsumedSubstring(end).trimStart()
      const followedByBatch = /^(?:Batch|Collection)(?![A-Za-z0-9])/i.test(next)
      const atEnd = !MEANINGFUL_CHARS.test(this.unconsumedSubstring(end))
      if (!insideBracket && !followedByBatch && !atEnd && this.episodeEnd == null) return

      this.consume(match.index, end)
      this.setReleaseKind('batch', 'complete')
    })
  }

  private isInsideEnclosed(start: number, end: number): boolean {
    return this.segments.some(
      (segment) => segment.enclosed && segment.innerStart <= start && segment.innerEnd >= end,
    )
  }

  private unconsumedSubstring(start: number): string {
    let result = ''
    for (let index = Math.max(0, start); index < this.text.length; index += 1) {
      if (this.consumed[index] === 0) result += this.text[index]
    }
    return result
  }

  private visibleText(): VisibleText {
    const chars: string[] = []
    const positions: number[] = []

    for (const chunk of this.chunks) {
      if (chunk.enclosed && isIgnorableMetadataChunk(chunk.text)) continue
      let residual = ''
      for (let index = chunk.start; index < chunk.end; index += 1) {
        if (this.consumed[index] === 0) residual += this.text[index]
      }
      if (!MEANINGFUL_CHARS.test(residual)) continue

      for (let index = chunk.start; index < chunk.end; index += 1) {
        if (this.consumed[index] === 1) continue
        chars.push(this.text[index])
        positions.push(index)
      }
      chars.push(' ')
      positions.push(-1)
    }

    return { text: chars.join(''), positions }
  }

  private consumeVisible(visible: VisibleText, start: number, length: number): void {
    let first = -1
    let last = -1
    for (let index = start; index < start + length; index += 1) {
      const position = visible.positions[index]
      if (position == null || position < 0) continue
      if (first === -1) first = position
      last = position
    }
    if (first !== -1 && last >= first) this.consume(first, last + 1)
  }

  private hasTrailingEpisodeAtEnd(): boolean {
    const pattern =
      /(?:^|[\s._\-–—~])(\d{1,4}(?:\.\d+)?)(?:v\d{1,3})?(?=\s*(?:[[(][^)\]]*[)\]])*\s*(?:\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts|flv|wmv|rmvb|ogm))?\s*$)/i
    const match = pattern.exec(this.text)
    return match != null && isValidEpisode(Number(match[1]))
  }

  private detectDashEpisode(): void {
    this.forEachAvailable(DASH_EPISODE_PATTERN, (match) => {
      // Ranges/dates (`01-12`, `2023-10-01`) keep attached digits protected.
      if (match.index > 0 && /\d/.test(this.text[match.index - 1] ?? '')) return
      const episode = Number(match[1])
      if (!isValidEpisode(episode)) return
      this.consume(match.index, match.index + match[0].length)
      this.setEpisode(episode, 'dash-episode', match[2] != null ? Number(match[2]) : undefined)
    })

    if (this.episode != null) {
      this.forEachAvailable(/(?<![A-Za-z0-9])END(?![A-Za-z0-9])/g, (match) => {
        this.consume(match.index, match.index + match[0].length)
        this.evidence.push('marker:end')
      })
    }
  }

  private consumeTrailingEpisode(): void {
    if (this.mediaType === 'movie' || this.episode != null) return

    const visible = this.visibleText()
    const pattern = /(?:^|[\s._\-–—~])(\d{1,4}(?:\.\d+)?)(?:v(\d{1,3}))?[^\p{L}\p{N}]*$/u
    const match = pattern.exec(visible.text)
    if (!match) return

    const episode = Number(match[1])
    if (!isValidEpisode(episode)) return

    const prefix = visible.text.slice(0, match.index).trim()
    if (!prefix || !MEANINGFUL_CHARS.test(prefix)) return

    this.consumeVisible(visible, match.index, match[0].length)
    this.setEpisode(episode, 'trailing', match[2] != null ? Number(match[2]) : undefined)
  }

  private extractTitles(
    fallbackTitle?: string,
  ): { en: string | null; zh: string | null; ja: string | null } | null {
    let titleText = ''

    for (const chunk of this.chunks) {
      if (chunk.enclosed && isIgnorableMetadataChunk(chunk.text)) continue
      let residual = ''
      for (let index = chunk.start; index < chunk.end; index += 1) {
        if (this.consumed[index] === 0) residual += this.text[index]
      }
      const cleaned = residual.replace(/\s+/g, ' ').trim()
      if (!cleaned || !MEANINGFUL_CHARS.test(cleaned)) continue
      titleText = titleText ? `${titleText} ${cleaned}` : cleaned
    }

    if (!titleText && fallbackTitle && typeof fallbackTitle === 'string') {
      titleText = normalizeReleaseText(fallbackTitle)
      if (titleText) this.evidence.push('title:fallback')
    }
    if (!titleText) return null

    const fields: Record<'en' | 'zh' | 'ja', string[]> = { en: [], zh: [], ja: [] }
    const parts = titleText
      .replace(/[{}]/g, ' | ')
      .split(/\s+(?:\/|\||｜)\s+/)
      .flatMap(splitBareSlashTitle)

    for (const part of parts) {
      for (const piece of splitScriptRuns(part)) {
        const cleaned = cleanTitlePiece(piece)
        if (!cleaned) continue
        const language = titleLanguage(cleaned)
        if (!fields[language].includes(cleaned)) fields[language].push(cleaned)
      }
    }

    const en = fields.en.length > 0 ? fields.en.join(' ').slice(0, MAX_TITLE_LENGTH) : null
    const zh = fields.zh.length > 0 ? fields.zh.join(' ').slice(0, MAX_TITLE_LENGTH) : null
    const ja = fields.ja.length > 0 ? fields.ja.join(' ').slice(0, MAX_TITLE_LENGTH) : null
    if (!en && !zh && !ja) return null

    if (en) this.evidence.push('title:en')
    if (zh) this.evidence.push('title:zh')
    if (ja) this.evidence.push('title:ja')
    return { en, zh, ja }
  }
}

/**
 * Parses a release name into structured fields. The function is total: any
 * string input returns either a ParsedRelease or null, never throws.
 */
export function parseRelease(raw: string, fallbackTitle?: string): ParsedRelease | null {
  if (typeof raw !== 'string') return null
  try {
    return new ReleaseParser(raw).run(fallbackTitle)
  } catch {
    return null
  }
}
