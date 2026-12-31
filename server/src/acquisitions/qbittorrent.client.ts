import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common'
import { env } from '../common/env'
import { parseHttpSource, parseMagnet } from './magnet'
import { fetchPublicHttpBuffer } from './rss.service'
import { extractTorrentInfohash } from './torrent-infohash'

const HASH_PATTERN = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i
const LOGIN_TTL_MS = 25 * 60_000
const LOGIN_TIMEOUT_MS = 10_000
const REQUEST_TIMEOUT_MS = 15_000
const TORRENT_FETCH_TIMEOUT_MS = 30_000
const TORRENT_MAX_BYTES = 10 * 1024 * 1024

/**
 * qBittorrent 5 renamed the paused states to stopped states. Older releases
 * and upgrades that still report a paused state are treated as equivalent.
 */
const STOPPED_TORRENT_STATES: ReadonlySet<string> = new Set([
  'stoppedDL',
  'stoppedUP',
  'pausedDL',
  'pausedUP',
])

export function isTorrentStoppedState(state: string | null | undefined): boolean {
  return typeof state === 'string' && STOPPED_TORRENT_STATES.has(state)
}

export interface QbittorrentTorrent {
  hash: string
  name: string
  state: string
  category: string
  save_path: string
  content_path?: string
  progress: number
  size: number
  downloaded: number
  uploaded: number
  dlspeed: number
  upspeed: number
  eta: number
  ratio: number
  num_seeds: number
  num_leechs: number
  num_complete?: number
  num_incomplete?: number
  added_on: number
  completion_on: number
  tags?: string
}

export interface QbittorrentFile {
  name: string
  size: number
  progress: number
  priority: number
  is_seed: boolean
  piece_range: [number, number]
  availability: number
}

export interface ListTorrentsFilter {
  category?: string
  hashes?: string[]
}

export type PreparedTorrentSource =
  | { kind: 'magnet'; url: string; infohash: string }
  | {
      kind: 'file'
      buffer: Buffer
      name: string
      infohash: string | null
      infohashError?: string
    }

export interface AddTorrentResult {
  infohash: string | null
}

export class QbittorrentRequestError extends BadGatewayException {
  constructor(
    message: string,
    readonly responseStatus: number,
  ) {
    super(message)
  }
}

export class DuplicateTorrentError extends BadGatewayException {
  readonly qbStatus = 409

  constructor(
    readonly infohash: string,
    message = `qBittorrent reports duplicate torrent (409 Conflict) for infohash ${infohash}`,
  ) {
    super(message)
  }
}

@Injectable()
export class QbittorrentService {
  private readonly baseUrl: string
  private readonly username: string
  private readonly password: string
  private readonly defaultCategory: string

  private cookie: string | null = null
  private cookieExpiresAt = 0
  private loginPromise: Promise<void> | null = null

  constructor() {
    this.baseUrl = env.QBITTORRENT_URL.replace(/\/+$/, '')
    this.username = env.QBITTORRENT_USERNAME
    this.password = env.QBITTORRENT_PASSWORD
    this.defaultCategory = env.QBITTORRENT_CATEGORY
  }

  isEnabled(): boolean {
    return this.password.trim().length > 0
  }

  async login(): Promise<void> {
    this.ensureEnabled()
    await this.ensureCookie(true)
  }

  async addTorrent(
    source: string,
    savePath?: string,
    category?: string,
    tags?: string,
  ): Promise<AddTorrentResult> {
    const prepared = await this.prepareTorrentSource(source)
    return this.addPreparedTorrent(prepared, savePath, category, tags)
  }

  /**
   * Resolves a magnet or fetches an HTTP .torrent once, exposing its v1
   * infohash to callers before they decide whether to submit it to qB.
   */
  async prepareTorrentSource(source: string): Promise<PreparedTorrentSource> {
    this.ensureEnabled()

    const value = source.trim()
    const magnet = parseMagnet(value)
    if (magnet) {
      return { kind: 'magnet', url: value, infohash: magnet.infohash }
    }

    const httpSource = parseHttpSource(value)
    if (!httpSource) {
      throw new BadRequestException(
        'Torrent source must be a magnet link (magnet:?xt=urn:btih:...) or an http(s) URL',
      )
    }

    // Fetch the .torrent in the backend instead of asking qBittorrent to
    // reach the feed's origin. This keeps the downloader isolated from RSS
    // sites and lets the API/worker use the configured HTTP proxy.
    const file = await this.fetchTorrentFile(httpSource)
    try {
      return {
        kind: 'file',
        buffer: file.buffer,
        name: file.name,
        infohash: extractTorrentInfohash(file.buffer),
      }
    } catch (error) {
      return {
        kind: 'file',
        buffer: file.buffer,
        name: file.name,
        infohash: null,
        infohashError: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async addPreparedTorrent(
    prepared: PreparedTorrentSource,
    savePath?: string,
    category?: string,
    tags?: string,
  ): Promise<AddTorrentResult> {
    this.ensureEnabled()
    try {
      if (prepared.kind === 'magnet') {
        await this.addTorrentUrl(prepared.url, savePath, category, tags)
      } else {
        await this.addTorrentFile(prepared.buffer, prepared.name, savePath, category, tags)
      }
    } catch (error) {
      if (
        prepared.infohash &&
        error instanceof QbittorrentRequestError &&
        error.responseStatus === 409
      ) {
        throw new DuplicateTorrentError(prepared.infohash)
      }
      throw error
    }
    return { infohash: prepared.infohash }
  }

  private async addTorrentUrl(
    value: string,
    savePath?: string,
    category?: string,
    tags?: string,
  ): Promise<void> {
    const body = new URLSearchParams()
    body.set('urls', value)
    const targetCategory = category?.trim() || this.defaultCategory
    if (targetCategory) body.set('category', targetCategory)
    if (tags?.trim()) body.set('tags', tags.trim())
    if (savePath?.trim()) {
      body.set('savepath', savePath.trim())
      body.set('autoTMM', 'false')
    }

    const response = await this.request('/api/v2/torrents/add', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    const result = (await response.text()).trim()
    if (result.toLowerCase() !== 'ok.' && result.toLowerCase() !== 'ok') {
      throw new BadGatewayException('qBittorrent rejected the torrent')
    }
  }

  private async addTorrentFile(
    buffer: Buffer,
    fileName: string,
    savePath?: string,
    category?: string,
    tags?: string,
  ): Promise<void> {
    const form = new FormData()
    form.append(
      'torrents',
      new Blob([new Uint8Array(buffer)], { type: 'application/x-bittorrent' }),
      fileName,
    )
    const targetCategory = category?.trim() || this.defaultCategory
    if (targetCategory) form.append('category', targetCategory)
    if (tags?.trim()) form.append('tags', tags.trim())
    if (savePath?.trim()) {
      form.append('savepath', savePath.trim())
      form.append('autoTMM', 'false')
    }

    const response = await this.request('/api/v2/torrents/add', {
      method: 'POST',
      body: form,
    })
    const result = (await response.text()).trim()
    if (result.startsWith('{')) {
      try {
        const parsed = JSON.parse(result) as {
          success_count?: number
          failure_count?: number
          added_torrent_ids?: string[]
        }
        const success =
          (parsed.added_torrent_ids?.length ?? 0) > 0 || (parsed.success_count ?? 0) > 0
        if (!success) {
          throw new BadGatewayException('qBittorrent did not confirm the torrent')
        }
        return
      } catch (error) {
        if (error instanceof BadGatewayException) throw error
        throw new BadGatewayException('qBittorrent returned invalid add-torrent JSON')
      }
    }
    if (result.toLowerCase() !== 'ok.' && result.toLowerCase() !== 'ok') {
      throw new BadGatewayException('qBittorrent rejected the torrent')
    }
  }

  private async fetchTorrentFile(source: URL): Promise<{ buffer: Buffer; name: string }> {
    let file
    try {
      file = await fetchPublicHttpBuffer(source.toString(), {
        maxBytes: TORRENT_MAX_BYTES,
        timeoutMs: TORRENT_FETCH_TIMEOUT_MS,
        label: 'Torrent URL',
      })
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof GatewayTimeoutException) {
        throw error
      }
      throw this.transportError('torrent download', error)
    }

    const contentType = file.contentType?.toLowerCase() ?? ''
    if (contentType.includes('text/html')) {
      throw new BadGatewayException('Torrent download returned HTML instead of a torrent file')
    }
    if (file.buffer.length === 0) {
      throw new BadGatewayException('Torrent download returned an empty file')
    }

    const finalUrl = new URL(file.url)
    const rawName = finalUrl.pathname.split('/').filter(Boolean).pop() ?? 'release.torrent'
    let name = rawName
    try {
      name = decodeURIComponent(rawName)
    } catch {
      // Keep the encoded path segment if it is not valid percent-encoding.
    }

    return {
      buffer: file.buffer,
      name: name.slice(-200) || 'release.torrent',
    }
  }

  async listTorrents(filter: ListTorrentsFilter = {}): Promise<QbittorrentTorrent[]> {
    this.ensureEnabled()

    const params = new URLSearchParams()
    if (filter.category?.trim()) params.set('category', filter.category.trim())
    if (filter.hashes?.length) {
      params.set('hashes', filter.hashes.map((hash) => this.assertHash(hash)).join('|'))
    }

    const query = params.toString()
    const response = await this.request(`/api/v2/torrents/info${query ? `?${query}` : ''}`)
    return this.readJson<QbittorrentTorrent[]>(response, 'torrent list')
  }

  async getTorrent(hash: string): Promise<QbittorrentTorrent> {
    const normalized = this.assertHash(hash)
    const torrents = await this.listTorrents({ hashes: [normalized] })
    const torrent = torrents.find((item) => item.hash.toLowerCase() === normalized)
    if (!torrent) {
      throw new NotFoundException(`Torrent ${normalized.slice(0, 8)} not found`)
    }
    return torrent
  }

  async getFiles(hash: string): Promise<QbittorrentFile[]> {
    this.ensureEnabled()
    const normalized = this.assertHash(hash)
    const response = await this.request(
      `/api/v2/torrents/files?hash=${encodeURIComponent(normalized)}`,
    )
    return this.readJson<QbittorrentFile[]>(response, 'torrent files')
  }

  async deleteTorrent(hash: string, deleteFiles = false): Promise<void> {
    this.ensureEnabled()
    const normalized = this.assertHash(hash)
    const body = new URLSearchParams({
      hashes: normalized,
      deleteFiles: deleteFiles ? 'true' : 'false',
    })
    const response = await this.request(
      '/api/v2/torrents/delete',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      },
      true,
      [404],
    )
    // qB may return 404 when the torrent disappeared between the task lookup
    // and the delete. The desired end state is already true.
    if (response.status === 404) return
  }

  async pauseTorrent(hash: string): Promise<void> {
    await this.runTorrentCommand(hash, 'stop', 'pause')
  }

  async resumeTorrent(hash: string): Promise<void> {
    await this.runTorrentCommand(hash, 'start', 'resume')
  }

  /**
   * qBittorrent 5 replaced /pause and /resume with /stop and /start. Fall
   * back to the legacy endpoint only when the server reports it as missing.
   */
  private async runTorrentCommand(
    hash: string,
    command: 'stop' | 'start',
    legacyCommand: 'pause' | 'resume',
  ): Promise<void> {
    this.ensureEnabled()
    const normalized = this.assertHash(hash)
    const init: RequestInit = {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ hashes: normalized }).toString(),
    }

    const response = await this.request(`/api/v2/torrents/${command}`, init, true, [404])
    if (response.status !== 404) return
    await this.request(`/api/v2/torrents/${legacyCommand}`, init)
  }

  private ensureEnabled(): void {
    if (!this.isEnabled()) {
      throw new ServiceUnavailableException(
        'qBittorrent integration is disabled: QBITTORRENT_PASSWORD is not configured',
      )
    }
  }

  private assertHash(hash: string): string {
    const value = hash.trim().toLowerCase()
    if (!HASH_PATTERN.test(value)) {
      throw new BadRequestException('Invalid torrent hash')
    }
    return value
  }

  private async ensureCookie(force = false): Promise<void> {
    if (!force && this.cookie && Date.now() < this.cookieExpiresAt) return
    if (!this.loginPromise) {
      this.loginPromise = this.performLogin().finally(() => {
        this.loginPromise = null
      })
    }
    await this.loginPromise
  }

  private async performLogin(): Promise<void> {
    const body = new URLSearchParams({
      username: this.username,
      password: this.password,
    })

    let response: Response
    try {
      response = await fetch(`${this.baseUrl}/api/v2/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          referer: `${this.baseUrl}/`,
          origin: this.baseUrl,
        },
        body: body.toString(),
        signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
      })
    } catch (error) {
      throw this.transportError('login', error)
    }

    const result = (await response.text()).trim()
    // qBittorrent 5.3 returns 204 with an empty body on success; older
    // versions return 200 with "Ok.".
    const loginAccepted = response.status === 204 || result === 'Ok.'
    if (!response.ok || !loginAccepted) {
      throw new UnauthorizedException(
        'qBittorrent login failed; check QBITTORRENT_USERNAME and QBITTORRENT_PASSWORD',
      )
    }

    const setCookies =
      typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    const fallbackCookie = response.headers.get('set-cookie')
    const cookieParts =
      setCookies.length > 0
        ? setCookies.map((value) => value.split(';')[0]?.trim() ?? '')
        : [fallbackCookie?.split(';')[0]?.trim() ?? '']
    const cookie = cookieParts.filter((value) => value.length > 0).join('; ')

    if (!cookie) {
      throw new BadGatewayException(
        'qBittorrent login succeeded without returning a session cookie',
      )
    }

    this.cookie = cookie
    this.cookieExpiresAt = Date.now() + LOGIN_TTL_MS
  }

  private async request(
    path: string,
    init: RequestInit = {},
    allowRetry = true,
    tolerateStatus: readonly number[] = [],
  ): Promise<Response> {
    this.ensureEnabled()
    await this.ensureCookie()

    const headers = new Headers(init.headers)
    if (this.cookie) headers.set('cookie', this.cookie)
    headers.set('referer', `${this.baseUrl}/`)

    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw this.transportError('request', error)
    }

    if (response.status === 401 || response.status === 403) {
      this.cookie = null
      this.cookieExpiresAt = 0
      if (allowRetry) {
        await this.ensureCookie(true)
        return this.request(path, init, false, tolerateStatus)
      }
      throw new UnauthorizedException('qBittorrent rejected the session')
    }

    if (!response.ok && !tolerateStatus.includes(response.status)) {
      const detail = (await response.text().catch(() => '')).trim().slice(0, 200)
      throw new QbittorrentRequestError(
        `qBittorrent request failed with status ${response.status}${detail ? `: ${detail}` : ''}`,
        response.status,
      )
    }

    return response
  }

  private async readJson<T>(response: Response, label: string): Promise<T> {
    try {
      const value: unknown = await response.json()
      return value as T
    } catch {
      throw new BadGatewayException(`qBittorrent returned invalid JSON for ${label}`)
    }
  }

  private transportError(action: string, error: unknown): Error {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return new GatewayTimeoutException(`qBittorrent ${action} timed out`)
    }
    return new BadGatewayException(`qBittorrent ${action} failed`)
  }
}
