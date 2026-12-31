import { createHash } from 'node:crypto'

const MAX_DEPTH = 64
const INFO_KEY = Buffer.from('info')
const PIECES_KEY = Buffer.from('pieces')
const PIECE_LENGTH_KEY = Buffer.from('piece length')

function invalid(message: string): never {
  throw new Error(`Invalid torrent file: ${message}`)
}

function isDigit(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x30 && byte <= 0x39
}

interface ByteString {
  start: number
  end: number
  next: number
}

function readByteString(buffer: Buffer, start: number): ByteString {
  if (start >= buffer.length) invalid('unexpected end of input')

  let cursor = start
  while (cursor < buffer.length && isDigit(buffer[cursor])) cursor += 1
  if (cursor === start || cursor >= buffer.length || buffer[cursor] !== 0x3a) {
    invalid('expected a byte string')
  }

  const lengthText = buffer.toString('ascii', start, cursor)
  if (lengthText.length > 1 && lengthText.startsWith('0')) {
    invalid('non-canonical byte-string length')
  }
  const length = Number(lengthText)
  if (!Number.isSafeInteger(length) || length < 0) invalid('invalid byte-string length')

  const bytesStart = cursor + 1
  const end = bytesStart + length
  if (end > buffer.length) invalid('truncated byte string')
  return { start: bytesStart, end, next: end }
}

function skipValue(buffer: Buffer, start: number, depth: number): number {
  if (depth > MAX_DEPTH) invalid('nesting is too deep')
  if (start >= buffer.length) invalid('unexpected end of input')

  const token = buffer[start]
  if (token === 0x69) {
    // i<integer>e
    let cursor = start + 1
    if (buffer[cursor] === 0x2d) cursor += 1
    const digitsStart = cursor
    while (cursor < buffer.length && isDigit(buffer[cursor])) cursor += 1
    if (cursor === digitsStart || cursor >= buffer.length || buffer[cursor] !== 0x65) {
      invalid('invalid integer')
    }
    return cursor + 1
  }

  if (token === 0x6c) {
    // l<values>e
    let cursor = start + 1
    while (cursor < buffer.length && buffer[cursor] !== 0x65) {
      cursor = skipValue(buffer, cursor, depth + 1)
    }
    if (cursor >= buffer.length) invalid('unterminated list')
    return cursor + 1
  }

  if (token === 0x64) {
    // d<key><value>...e
    let cursor = start + 1
    while (cursor < buffer.length && buffer[cursor] !== 0x65) {
      const key = readByteString(buffer, cursor)
      cursor = skipValue(buffer, key.next, depth + 1)
    }
    if (cursor >= buffer.length) invalid('unterminated dictionary')
    return cursor + 1
  }

  if (isDigit(token)) return readByteString(buffer, start).next
  invalid('unsupported bencode token')
}

/**
 * Extracts the BitTorrent v1 infohash: SHA-1 over the exact bencoded `info`
 * dictionary bytes. Throws on malformed torrents and v2-only info
 * dictionaries without the v1 `pieces` metadata.
 */
export function extractTorrentInfohash(buffer: Buffer): string {
  if (buffer.length === 0) invalid('empty file')
  if (buffer[0] !== 0x64) invalid('top-level value is not a dictionary')

  let cursor = 1
  let infoStart = -1
  let infoEnd = -1
  let hasPieces = false
  let hasPieceLength = false

  while (true) {
    if (cursor >= buffer.length) invalid('unterminated top-level dictionary')
    if (buffer[cursor] === 0x65) break
    if (!isDigit(buffer[cursor])) invalid('dictionary key must be a byte string')

    const key = readByteString(buffer, cursor)
    const valueStart = key.next
    const valueEnd = skipValue(buffer, valueStart, 1)

    if (key.end - key.start === INFO_KEY.length) {
      const slice = buffer.subarray(key.start, key.end)
      if (slice.equals(INFO_KEY)) {
        if (infoStart !== -1) invalid('duplicate info dictionary')
        infoStart = valueStart
        infoEnd = valueEnd
      }
    }
    cursor = valueEnd
  }

  if (infoStart === -1) invalid('missing info dictionary')
  if (buffer[infoStart] !== 0x64) invalid('info value is not a dictionary')

  let infoCursor = infoStart + 1
  while (true) {
    if (infoCursor >= infoEnd) invalid('unterminated info dictionary')
    if (buffer[infoCursor] === 0x65) break
    if (!isDigit(buffer[infoCursor])) invalid('info dictionary key must be a byte string')

    const key = readByteString(buffer, infoCursor)
    const keySlice = buffer.subarray(key.start, key.end)
    if (keySlice.equals(PIECES_KEY)) hasPieces = true
    if (keySlice.equals(PIECE_LENGTH_KEY)) hasPieceLength = true
    infoCursor = skipValue(buffer, key.next, 2)
  }

  if (!hasPieces || !hasPieceLength) invalid('missing v1 pieces metadata')

  return createHash('sha1').update(buffer.subarray(infoStart, infoEnd)).digest('hex')
}
