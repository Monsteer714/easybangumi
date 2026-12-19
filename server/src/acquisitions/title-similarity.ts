/** Normalizes a title for case/punctuation-insensitive matching. */
export function normalizeTitle(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function diceCoefficient(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const value of left) {
    if (right.has(value)) intersection += 1
  }
  return (2 * intersection) / (left.size + right.size)
}

function bigrams(value: string): Set<string> {
  if (value.length === 0) return new Set()
  if (value.length === 1) return new Set([value])
  const result = new Set<string>()
  for (let index = 0; index < value.length - 1; index += 1) {
    result.add(value.slice(index, index + 2))
  }
  return result
}

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

export const CHINESE_SEASON_PATTERN =
  /第\s*([0-9零〇一二两三四五六七八九十百]+)\s*[季期](?:\s*(?:前半|后半))?/i
const CHINESE_SEASON_GLOBAL_PATTERN = new RegExp(CHINESE_SEASON_PATTERN.source, 'gi')

export function parseChineseNumber(value: string): number | null {
  if (/^\d+$/.test(value)) return Number(value)
  if (!value) return null

  if (value.includes('百')) {
    const parts = value.split('百')
    if (parts.length > 2) return null
    const left = parts[0] ?? ''
    const right = parts[1] ?? ''
    const hundreds = left ? CHINESE_DIGITS[left] : 1
    if (hundreds == null) return null
    if (!right) return hundreds * 100
    const remainder = right.replace(/^零/, '')
    if (!remainder) return hundreds * 100
    const rest = parseChineseNumber(remainder)
    return rest == null ? null : hundreds * 100 + rest
  }

  if (value.includes('十')) {
    const parts = value.split('十')
    if (parts.length > 2) return null
    const digits = parts[0] ? CHINESE_DIGITS[parts[0]] : 1
    const ones = parts[1] ? CHINESE_DIGITS[parts[1]] : 0
    if (digits == null || ones == null) return null
    return digits * 10 + ones
  }

  if (value.length === 1) return CHINESE_DIGITS[value] ?? null
  return null
}

/** Extracts an explicit season marker from a catalog title, if present. */
export function seasonFromTitle(value: string): number | null {
  const chinese = CHINESE_SEASON_PATTERN.exec(value)
  if (chinese) {
    const season = parseChineseNumber(chinese[1] ?? '')
    if (season != null) return season
  }

  const ordinal = /(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+season/i.exec(value)
  if (ordinal) return Number(ordinal[1])

  const named = /(?<![A-Za-z0-9])season\s*(\d{1,2})(?![A-Za-z0-9])/i.exec(value)
  if (named) return Number(named[1])

  const short = /(?<![A-Za-z0-9])S(\d{1,2})(?![A-Za-z0-9])/i.exec(value)
  return short ? Number(short[1]) : null
}

/** Removes season markers before comparing a title or release name. */
export function stripSeasonMarkers(value: string): string {
  return value
    .replace(/(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+season(?![A-Za-z0-9])/gi, ' ')
    .replace(/(?<![A-Za-z0-9])season\s*\d{1,2}(?![A-Za-z0-9])/gi, ' ')
    .replace(CHINESE_SEASON_GLOBAL_PATTERN, ' ')
    .replace(/(?<![A-Za-z0-9])S\d{1,2}(?![A-Za-z0-9])/gi, ' ')
}

/** Compares two already-normalized titles with a token/character bigram score. */
export function titleSimilarity(left: string, right: string): number {
  if (!left || !right) return 0
  if (left === right) return 1

  const compactLeft = left.replace(/\s+/g, '')
  const compactRight = right.replace(/\s+/g, '')
  if (compactLeft === compactRight) return 1

  const shorter = compactLeft.length <= compactRight.length ? compactLeft : compactRight
  const longer = compactLeft.length <= compactRight.length ? compactRight : compactLeft
  if (shorter.length >= 3 && longer.includes(shorter)) {
    return Math.min(0.95, 0.75 + 0.2 * (shorter.length / longer.length))
  }

  const tokenScore = diceCoefficient(
    new Set(left.split(' ').filter(Boolean)),
    new Set(right.split(' ').filter(Boolean)),
  )
  const characterScore = diceCoefficient(bigrams(compactLeft), bigrams(compactRight))
  return Math.max(tokenScore, characterScore)
}
