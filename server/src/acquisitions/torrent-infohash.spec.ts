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

  it('rejects v2-only info dictionaries without v1 pieces metadata', () => {
    const v2Info = Buffer.from('d12:meta versioni2e4:name4:teste')
    const buffer = Buffer.concat([Buffer.from('d4:info'), v2Info, Buffer.from('e')])

    expect(() => extractTorrentInfohash(buffer)).toThrow(/missing v1 pieces metadata/)
  })

  it('rejects malformed and truncated torrent files', () => {
    expect(() => extractTorrentInfohash(Buffer.alloc(0))).toThrow(/empty file/)
    expect(() => extractTorrentInfohash(Buffer.from('not-bencode'))).toThrow(/not a dictionary/)
    expect(() => extractTorrentInfohash(Buffer.from('d4:infod4:name4:teste'))).toThrow(
      /unterminated/,
    )
    expect(() => extractTorrentInfohash(Buffer.from('d4:infod6:lengthi1e4:name4:teste'))).toThrow(
      /unterminated top-level dictionary/,
    )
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
