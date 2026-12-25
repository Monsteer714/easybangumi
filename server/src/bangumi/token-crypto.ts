import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export const BANGUMI_TOKEN_CIPHERTEXT_PREFIX = 'v1:'
export const BANGUMI_TOKEN_KEY_BYTES = 32

const IV_BYTES = 12
const TAG_BYTES = 16
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const BASE64_32_BYTE_PATTERN = /^[A-Za-z0-9+/]{43}=$/

export class BangumiTokenCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BangumiTokenCryptoError'
  }
}

export function decodeTokenEncryptionKey(raw: string): Buffer {
  if (typeof raw !== 'string' || !BASE64_32_BYTE_PATTERN.test(raw)) {
    throw new BangumiTokenCryptoError(
      'BANGUMI_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key',
    )
  }
  const key = Buffer.from(raw, 'base64')
  if (key.length !== BANGUMI_TOKEN_KEY_BYTES || key.toString('base64') !== raw) {
    throw new BangumiTokenCryptoError(
      'BANGUMI_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key',
    )
  }
  return key
}

function validateKey(key: Uint8Array): Buffer {
  if (!(key instanceof Uint8Array) || key.length !== BANGUMI_TOKEN_KEY_BYTES) {
    throw new BangumiTokenCryptoError('Bangumi token encryption key must be 32 bytes')
  }
  return Buffer.from(key)
}

export function encryptBangumiToken(plaintext: string, key: Uint8Array): string {
  const keyBuffer = validateKey(key)
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new BangumiTokenCryptoError('Bangumi token must be a non-empty string')
  }
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', keyBuffer, iv, { authTagLength: TAG_BYTES })
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${BANGUMI_TOKEN_CIPHERTEXT_PREFIX}${Buffer.concat([iv, tag, ciphertext]).toString('base64url')}`
}

export function decryptBangumiToken(payload: string, key: Uint8Array): string {
  const keyBuffer = validateKey(key)
  if (typeof payload !== 'string' || !payload.startsWith(BANGUMI_TOKEN_CIPHERTEXT_PREFIX)) {
    throw new BangumiTokenCryptoError('Bangumi token ciphertext has an unsupported format')
  }
  const encoded = payload.slice(BANGUMI_TOKEN_CIPHERTEXT_PREFIX.length)
  if (!BASE64URL_PATTERN.test(encoded)) {
    throw new BangumiTokenCryptoError('Bangumi token ciphertext has an unsupported format')
  }
  const combined = Buffer.from(encoded, 'base64url')
  if (combined.length < IV_BYTES + TAG_BYTES || combined.toString('base64url') !== encoded) {
    throw new BangumiTokenCryptoError('Bangumi token ciphertext has an unsupported format')
  }

  const iv = combined.subarray(0, IV_BYTES)
  const tag = combined.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const ciphertext = combined.subarray(IV_BYTES + TAG_BYTES)
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyBuffer, iv, {
      authTagLength: TAG_BYTES,
    })
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throw new BangumiTokenCryptoError('Bangumi token could not be decrypted')
  }
}
