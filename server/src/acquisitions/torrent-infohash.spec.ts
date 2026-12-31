import { describe, expect, it } from 'vitest'
import { extractTorrentInfohash } from './torrent-infohash'

const INFO_FIXTURE_HASH = '7161be9b4746b973cc894f0322eb6abce6e9e831'

function infoBuffer(extra = ''): Buffer {
  return Buffer.concat([
    Buffer.from('d6:lengthi123e4:name8:test.mp46:pieces20:'),
    Buffer.from('01234567890123456789'),
    Buffer.from('12:piece lengthi16384e'),
    Buffer.from(extra),
    Buffer.from('e'),
  ])
}

function torrentBuffer(extraTopLevel = ''): Buffer {
  return Buffer.concat([
    Buffer.from('d'),
    Buffer.from(extraTopLevel),
    Buffer.from('4:info'),
    infoBuffer(),
    Buffer.from('e'),
  ])
}

describe('extractTorrentInfohash', () => {
  it('hashes the exact bencoded top-level info dictionary', () => {
    expect(extractTorrentInfohash(torrentBuffer())).toBe(INFO_FIXTURE_HASH)
  })

  it('ignores other top-level keys and nested dicts containing an info-looking key', () => {
    const meta = '4:metad4:infod4:name4:fakeee'
    const announce = '8:announce8:http://a'
    const buffer = Buffer.concat([
      Buffer.from('d'),
      Buffer.from(meta),
      Buffer.from(announce),
      Buffer.from('4:info'),
      infoBuffer(),
      Buffer.from('e'),
    ])

    expect(extractTorrentInfohash(buffer)).toBe(INFO_FIXTURE_HASH)
  })

  it('accepts valid nested lists, strings, and negative integers outside info', () => {
    const buffer = Buffer.concat([
      Buffer.from('d4:metali-1e3:abce4:info'),
      infoBuffer(),
      Buffer.from('e'),
    ])

    expect(extractTorrentInfohash(buffer)).toBe(INFO_FIXTURE_HASH)
  })

  it('rejects v2-only info dictionaries without v1 pieces metadata', () => {
    const v2Info = Buffer.from('d12:meta versioni2e4:name4:teste')
    const buffer = Buffer.concat([Buffer.from('d4:info'), v2Info, Buffer.from('e')])

    expect(() => extractTorrentInfohash(buffer)).toThrow(/missing v1 pieces metadata/)
  })

  it.each([
    ['empty file', Buffer.alloc(0), /empty file/],
    ['not a dictionary', Buffer.from('not-bencode'), /not a dictionary/],
    ['invalid byte-string terminator', Buffer.from('d1x'), /expected a byte string/],
    ['non-canonical byte-string length', Buffer.from('d01:ai1ee'), /non-canonical/],
    [
      'unsafe byte-string length',
      Buffer.from('d99999999999999999999:abce'),
      /invalid byte-string length/,
    ],
    ['truncated byte string', Buffer.from('d4:meta10:abc'), /truncated byte string/],
    ['unexpected end of input', Buffer.from('d4:meta'), /unexpected end of input/],
    ['invalid integer', Buffer.from('d1:ai--1ee'), /invalid integer/],
    ['unterminated list', Buffer.from('d4:metal3:abc'), /unterminated list/],
    ['unterminated dictionary', Buffer.from('d4:metad4:name4:test'), /unterminated dictionary/],
    ['unsupported token', Buffer.from('d4:metax'), /unsupported bencode token/],
    [
      'nesting too deep',
      Buffer.from(`d4:meta${'l'.repeat(65)}${'e'.repeat(65)}e`),
      /nesting is too deep/,
    ],
    ['non-string dictionary key', Buffer.from('d1:ai1ex'), /dictionary key must be a byte string/],
    ['missing info dictionary', Buffer.from('d1:ai1ee'), /missing info dictionary/],
    ['info not a dictionary', Buffer.from('d4:info3:abce'), /info value is not a dictionary/],
    [
      'unterminated top-level dictionary',
      Buffer.from('d4:infod4:name4:teste'),
      /unterminated top-level dictionary/,
    ],
    [
      'unterminated top-level after info value',
      Buffer.from('d4:infod6:lengthi1e4:name4:teste'),
      /unterminated top-level dictionary/,
    ],
  ] as const)('rejects malformed input: %s', (_label, buffer, pattern) => {
    expect(() => extractTorrentInfohash(buffer)).toThrow(pattern)
  })

  it('rejects duplicate top-level info dictionaries', () => {
    const info = infoBuffer()
    const buffer = Buffer.concat([
      Buffer.from('d4:info'),
      info,
      Buffer.from('4:info'),
      info,
      Buffer.from('e'),
    ])

    expect(() => extractTorrentInfohash(buffer)).toThrow(/duplicate info dictionary/)
  })
})
