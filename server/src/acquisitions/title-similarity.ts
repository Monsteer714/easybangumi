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

/** Extracts an explicit season marker from a catalog title, if present. */
export function seasonFromTitle(value: string): number | null {
  const chinese = /第\s*(\d{1,2})\s*[季期]/.exec(value)
  if (chinese) return Number(chinese[1])

  const ordinal = /(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)\s+season/i.exec(value)
  if (ordinal) return Number(ordinal[1])

  const named = /(?<![A-Za-z0-9])season\s*(\d{1,2})(?![A-Za-z0-9])/i.exec(value)
  if (named) return Number(named[1])

  const short = /(?<![A-Za-z0-9])S(\d{1,2})(?![A-Za-z0-9])/i.exec(value)
  return short ? Number(short[1]) : null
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
