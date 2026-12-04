const HEX_INFOHASH = /^[0-9a-f]{40}$/i
const BASE32_INFOHASH = /^[a-z2-7]{32}$/i
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

export interface ParsedMagnet {
  infohash: string
  displayName: string | null
}

function decodeBase32(value: string): string {
  let buffer = 0
  let bits = 0
  const bytes: number[] = []

  for (const character of value.toLowerCase()) {
    const index = BASE32_ALPHABET.indexOf(character)
    if (index === -1) throw new Error('Invalid base32 infohash')
    buffer = (buffer << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >>> bits) & 0xff)
      buffer &= (1 << bits) - 1
    }
  }

  return Buffer.from(bytes).toString('hex')
}

/** Normalizes a BitTorrent v1 infohash (40 hex or 32 base32) to lowercase hex. */
export function normalizeInfohash(value: string): string | null {
  const candidate = value.trim()
  if (HEX_INFOHASH.test(candidate)) return candidate.toLowerCase()
  if (!BASE32_INFOHASH.test(candidate)) return null
  try {
    return decodeBase32(candidate)
  } catch {
    return null
  }
}

/**
 * Extracts the v1 infohash and optional display name from a magnet URI.
 * Returns null for anything that is not a `magnet:?xt=urn:btih:...` link.
 */
export function parseMagnet(input: string): ParsedMagnet | null {
  const raw = input.trim()
  if (!/^magnet:\?xt=urn:btih:/i.test(raw)) return null

  let params: URLSearchParams
  try {
    params = new URL(raw).searchParams
  } catch {
    return null
  }

  const xt = params.getAll('xt').find((value) => /^urn:btih:/i.test(value))
  if (!xt) return null

  const infohash = normalizeInfohash(xt.replace(/^urn:btih:/i, ''))
  if (!infohash) return null

  const displayName = params.get('dn')?.trim()
  return {
    infohash,
    displayName: displayName ? displayName.slice(0, 300) : null,
  }
}

export function parseHttpSource(input: string): URL | null {
  try {
    const url = new URL(input.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    return url
  } catch {
    return null
  }
}
