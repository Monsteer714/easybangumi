import { z } from 'zod'
import { decodeTokenEncryptionKey } from './token-crypto'

const DEFAULT_AUTHORIZE_URL = 'https://bgm.tv/oauth/authorize'
const DEFAULT_TOKEN_URL = 'https://bgm.tv/oauth/access_token'
const DEFAULT_API_BASE_URL = 'https://api.bgm.tv'
const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

export interface BangumiOAuthEnv {
  BANGUMI_OAUTH_CLIENT_ID?: string
  BANGUMI_OAUTH_CLIENT_SECRET?: string
  BANGUMI_OAUTH_REDIRECT_URI?: string
  BANGUMI_OAUTH_AUTHORIZE_URL?: string
  BANGUMI_OAUTH_TOKEN_URL?: string
  BANGUMI_API_BASE_URL?: string
  BANGUMI_TOKEN_ENCRYPTION_KEY?: string
}

export interface BangumiOAuthDisabledConfig {
  enabled: false
}

export interface BangumiOAuthEnabledConfig {
  enabled: true
  clientId: string
  clientSecret: string
  redirectUri: string
  authorizeUrl: string
  tokenUrl: string
  apiBaseUrl: string
  tokenEncryptionKey: Buffer
}

export type BangumiOAuthConfig = BangumiOAuthDisabledConfig | BangumiOAuthEnabledConfig

export const optionalBangumiOAuthEnv = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional(),
)

export const bangumiOAuthEnvShape = {
  BANGUMI_OAUTH_CLIENT_ID: optionalBangumiOAuthEnv,
  BANGUMI_OAUTH_CLIENT_SECRET: optionalBangumiOAuthEnv,
  BANGUMI_OAUTH_REDIRECT_URI: optionalBangumiOAuthEnv,
  BANGUMI_OAUTH_AUTHORIZE_URL: optionalBangumiOAuthEnv,
  BANGUMI_OAUTH_TOKEN_URL: optionalBangumiOAuthEnv,
  BANGUMI_API_BASE_URL: optionalBangumiOAuthEnv,
  BANGUMI_TOKEN_ENCRYPTION_KEY: optionalBangumiOAuthEnv,
}

function readRaw(source: BangumiOAuthEnv, name: keyof BangumiOAuthEnv): string | undefined {
  const value = source[name]
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function readTrimmed(source: BangumiOAuthEnv, name: keyof BangumiOAuthEnv): string | undefined {
  return readRaw(source, name)?.trim()
}

function parseUrl(raw: string, label: string, allowAnyHttp: boolean): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`${label} must be a valid absolute URL`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain credentials`)
  }
  const localHttp = parsed.protocol === 'http:' && LOCAL_HTTP_HOSTS.has(parsed.hostname)
  if (
    parsed.protocol !== 'https:' &&
    !(allowAnyHttp && parsed.protocol === 'http:') &&
    !localHttp
  ) {
    throw new Error(`${label} must use HTTPS or localhost HTTP`)
  }
  return parsed
}

export function normalizeBangumiEndpointUrl(raw: string, label: string): string {
  const parsed = parseUrl(raw.trim(), label, false)
  if (parsed.search) throw new Error(`${label} must not contain a query string`)
  if (parsed.hash) throw new Error(`${label} must not contain a fragment`)
  return parsed.toString().replace(/\/+$/, '')
}

export function normalizeBangumiRedirectUri(raw: string): string {
  const parsed = parseUrl(raw.trim(), 'BANGUMI_OAUTH_REDIRECT_URI', true)
  if (parsed.hash) throw new Error('BANGUMI_OAUTH_REDIRECT_URI must not contain a fragment')
  return parsed.toString()
}

export function parseBangumiOAuthConfig(source: BangumiOAuthEnv): BangumiOAuthConfig {
  const names: Array<keyof BangumiOAuthEnv> = [
    'BANGUMI_OAUTH_CLIENT_ID',
    'BANGUMI_OAUTH_CLIENT_SECRET',
    'BANGUMI_OAUTH_REDIRECT_URI',
    'BANGUMI_OAUTH_AUTHORIZE_URL',
    'BANGUMI_OAUTH_TOKEN_URL',
    'BANGUMI_API_BASE_URL',
    'BANGUMI_TOKEN_ENCRYPTION_KEY',
  ]
  if (!names.some((name) => readRaw(source, name) !== undefined)) {
    return { enabled: false }
  }

  const clientId = readTrimmed(source, 'BANGUMI_OAUTH_CLIENT_ID')
  const clientSecret = readTrimmed(source, 'BANGUMI_OAUTH_CLIENT_SECRET')
  const redirectUri = readTrimmed(source, 'BANGUMI_OAUTH_REDIRECT_URI')
  const tokenEncryptionKeyRaw = readRaw(source, 'BANGUMI_TOKEN_ENCRYPTION_KEY')
  if (
    clientId === undefined ||
    clientSecret === undefined ||
    redirectUri === undefined ||
    tokenEncryptionKeyRaw === undefined
  ) {
    const missing = [
      clientId === undefined ? 'BANGUMI_OAUTH_CLIENT_ID' : null,
      clientSecret === undefined ? 'BANGUMI_OAUTH_CLIENT_SECRET' : null,
      redirectUri === undefined ? 'BANGUMI_OAUTH_REDIRECT_URI' : null,
      tokenEncryptionKeyRaw === undefined ? 'BANGUMI_TOKEN_ENCRYPTION_KEY' : null,
    ].filter((name): name is string => name !== null)
    throw new Error(`Partial Bangumi OAuth configuration: missing ${missing.join(', ')}`)
  }

  const tokenEncryptionKey = decodeTokenEncryptionKey(tokenEncryptionKeyRaw)
  const authorizeUrl = normalizeBangumiEndpointUrl(
    readTrimmed(source, 'BANGUMI_OAUTH_AUTHORIZE_URL') ?? DEFAULT_AUTHORIZE_URL,
    'BANGUMI_OAUTH_AUTHORIZE_URL',
  )
  const tokenUrl = normalizeBangumiEndpointUrl(
    readTrimmed(source, 'BANGUMI_OAUTH_TOKEN_URL') ?? DEFAULT_TOKEN_URL,
    'BANGUMI_OAUTH_TOKEN_URL',
  )
  const apiBaseUrl = normalizeBangumiEndpointUrl(
    readTrimmed(source, 'BANGUMI_API_BASE_URL') ?? DEFAULT_API_BASE_URL,
    'BANGUMI_API_BASE_URL',
  )

  return {
    enabled: true,
    clientId,
    clientSecret,
    redirectUri: normalizeBangumiRedirectUri(redirectUri),
    authorizeUrl,
    tokenUrl,
    apiBaseUrl,
    tokenEncryptionKey,
  }
}
