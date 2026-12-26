import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  BANGUMI_TOKEN_CIPHERTEXT_PREFIX,
  BangumiTokenCryptoError,
  decodeTokenEncryptionKey,
  decryptBangumiToken,
  encryptBangumiToken,
} from './token-crypto'

function testKey(): Buffer {
  return randomBytes(32)
}

describe('Bangumi token encryption', () => {
  it('round-trips tokens with authenticated v1 ciphertext', () => {
    const key = testKey()
    const plaintext = 'refresh-token-令牌-123'

    const first = encryptBangumiToken(plaintext, key)
    const second = encryptBangumiToken(plaintext, key)

    expect(first.startsWith(BANGUMI_TOKEN_CIPHERTEXT_PREFIX)).toBe(true)
    expect(first).not.toBe(second)
    expect(first).not.toContain(plaintext)
    expect(decryptBangumiToken(first, key)).toBe(plaintext)
    expect(decryptBangumiToken(second, key)).toBe(plaintext)
  })

  it('rejects tampered ciphertext, wrong keys, and malformed payloads', () => {
    const key = testKey()
    const payload = encryptBangumiToken('access-token', key)
    const encoded = payload.slice(BANGUMI_TOKEN_CIPHERTEXT_PREFIX.length)
    const tamperedBody = `${encoded.slice(0, -2)}${encoded.endsWith('AA') ? 'BB' : 'AA'}`
    const tampered = `${BANGUMI_TOKEN_CIPHERTEXT_PREFIX}${tamperedBody}`

    expect(() => decryptBangumiToken(tampered, key)).toThrow(BangumiTokenCryptoError)
    expect(() => decryptBangumiToken(payload, testKey())).toThrow(BangumiTokenCryptoError)
    for (const malformed of ['', 'v2:abcd', 'v1:', 'v1:not base64!', 'v1:AAAA']) {
      expect(() => decryptBangumiToken(malformed, key)).toThrow(BangumiTokenCryptoError)
    }
  })

  it('rejects invalid keys and empty plaintext', () => {
    const key = testKey()
    expect(() => encryptBangumiToken('', key)).toThrow(BangumiTokenCryptoError)
    expect(() => encryptBangumiToken('token', Buffer.alloc(31))).toThrow(BangumiTokenCryptoError)
    expect(() => decryptBangumiToken('v1:AAAA', Buffer.alloc(33))).toThrow(BangumiTokenCryptoError)
  })

  it('strictly decodes 32-byte base64 keys', () => {
    const encoded = testKey().toString('base64')
    const decoded = decodeTokenEncryptionKey(encoded)
    expect(decoded).toHaveLength(32)
    expect(decoded.toString('base64')).toBe(encoded)

    const base64url = decoded.toString('base64url')
    for (const invalid of [
      '',
      `${encoded.slice(0, -1)}`,
      base64url,
      `${encoded}\n`,
      ` ${encoded}`,
      decoded.subarray(0, 31).toString('base64'),
    ]) {
      expect(() => decodeTokenEncryptionKey(invalid)).toThrow(BangumiTokenCryptoError)
    }
  })
})
