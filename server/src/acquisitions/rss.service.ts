import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import type { RssFeed } from '@prisma/client'
import { XMLParser } from 'fast-xml-parser'
import type { LookupAddress } from 'node:dns'
import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { env } from '../common/env'
import { CatalogImportService } from '../catalog/catalog-import.service'
import { JOBS_PORT, type JobsPort } from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'
import { matchReleaseWithFallback, releaseDisplayTitle } from './release/match'
import { parseRelease } from './release/parser'
import { admitRelease } from './release/policy'
import { animeSeason, episodeRangeReviewReason, resolveEpisodeNumber } from './release/episode'
import { DUPLICATE_BOUND_ERROR_PREFIX } from './duplicate-torrent'
import { parseMagnet } from './magnet'
import { proxyAuthorization, proxyResponse, proxyUrlFor } from './rss-proxy'

const MAX_FEED_ITEMS = 100
const MAX_FEED_BYTES = 5 * 1024 * 1024
const MAX_REDIRECTS = 4
const FETCH_TIMEOUT_MS = 15_000

const PRIVATE_IPV4 = new BlockList()
PRIVATE_IPV4.addSubnet('0.0.0.0', 8, 'ipv4')
PRIVATE_IPV4.addSubnet('10.0.0.0', 8, 'ipv4')
PRIVATE_IPV4.addSubnet('100.64.0.0', 10, 'ipv4')
PRIVATE_IPV4.addSubnet('127.0.0.0', 8, 'ipv4')
PRIVATE_IPV4.addSubnet('169.254.0.0', 16, 'ipv4')
PRIVATE_IPV4.addSubnet('172.16.0.0', 12, 'ipv4')
PRIVATE_IPV4.addSubnet('192.0.0.0', 24, 'ipv4')
PRIVATE_IPV4.addSubnet('192.0.2.0', 24, 'ipv4')
PRIVATE_IPV4.addSubnet('192.88.99.0', 24, 'ipv4')
PRIVATE_IPV4.addSubnet('192.168.0.0', 16, 'ipv4')
PRIVATE_IPV4.addSubnet('198.18.0.0', 15, 'ipv4')
PRIVATE_IPV4.addSubnet('198.51.100.0', 24, 'ipv4')
PRIVATE_IPV4.addSubnet('203.0.113.0', 24, 'ipv4')
PRIVATE_IPV4.addSubnet('224.0.0.0', 4, 'ipv4')
PRIVATE_IPV4.addSubnet('240.0.0.0', 4, 'ipv4')

const PRIVATE_IPV6 = new BlockList()
PRIVATE_IPV6.addSubnet('::', 96, 'ipv6')
PRIVATE_IPV6.addSubnet('::ffff:0:0', 96, 'ipv6')
PRIVATE_IPV6.addSubnet('64:ff9b::', 96, 'ipv6')
PRIVATE_IPV6.addSubnet('64:ff9b:1::', 48, 'ipv6')
PRIVATE_IPV6.addSubnet('100::', 64, 'ipv6')
PRIVATE_IPV6.addSubnet('2001::', 32, 'ipv6')
PRIVATE_IPV6.addSubnet('2001:10::', 28, 'ipv6')
PRIVATE_IPV6.addSubnet('2001:db8::', 32, 'ipv6')
PRIVATE_IPV6.addSubnet('2002::', 16, 'ipv6')
PRIVATE_IPV6.addSubnet('fc00::', 7, 'ipv6')
PRIVATE_IPV6.addSubnet('fe80::', 10, 'ipv6')
PRIVATE_IPV6.addSubnet('fec0::', 10, 'ipv6')
PRIVATE_IPV6.addSubnet('ff00::', 8, 'ipv6')

type XmlRecord = Record<string, unknown>

export type HostResolver = (hostname: string) => Promise<LookupAddress[]>

export interface ResolvedHttpUrl {
  url: URL
  addresses: LookupAddress[]
}

export interface FeedItem {
  title: string
  enclosureUrl: string
  guid: string | null
  pubDate: string | null
}

export interface RssSyncFeedResult {
  feedId: string
  feedName: string
  created: number
  skipped: number
  review: number
  failed: number
  error?: string
}

export interface RssSyncSummary {
  feeds: RssSyncFeedResult[]
  created: number
  skipped: number
  review: number
  failed: number
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
})

function asRecord(value: unknown): XmlRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as XmlRecord)
    : null
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  return value == null ? [] : [value]
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') {
    const text = value.trim()
    return text.length > 0 ? text : null
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  const record = asRecord(value)
  if (!record) return null
  const text = record['#text']
  if (typeof text === 'string' || typeof text === 'number') {
    const normalized = String(text).trim()
    return normalized.length > 0 ? normalized : null
  }
  return null
}

function linkOf(item: XmlRecord): string | null {
  const link = item.link
  if (typeof link === 'string') {
    const value = link.trim()
    return value.length > 0 ? value : null
  }
  for (const candidate of toArray(link)) {
    const record = asRecord(candidate)
    if (!record) continue
    const rel = typeof record['@_rel'] === 'string' ? record['@_rel'] : null
    const href = typeof record['@_href'] === 'string' ? record['@_href'] : null
    if (href && (rel === null || rel === 'alternate')) return href.trim()
  }
  return null
}

function enclosureUrlOf(item: XmlRecord): string | null {
  for (const candidate of toArray(item.enclosure)) {
    const record = asRecord(candidate)
    if (!record) continue
    const url = typeof record['@_url'] === 'string' ? record['@_url'] : null
    if (url?.trim()) return url.trim()
  }

  for (const candidate of toArray(item.link)) {
    const record = asRecord(candidate)
    if (!record) continue
    const rel = typeof record['@_rel'] === 'string' ? record['@_rel'] : null
    const type = typeof record['@_type'] === 'string' ? record['@_type'] : null
    const href = typeof record['@_href'] === 'string' ? record['@_href'] : null
    if (href?.trim() && (rel === 'enclosure' || type === 'application/x-bittorrent')) {
      return href.trim()
    }
  }

  return null
}

function normalizeHostname(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '')
}

function isPrivateAddress(value: string): boolean {
  let host = normalizeHostname(value)

  if (host.length === 0 || host.includes('%')) return true

  // WHATWG URL parsing canonicalizes decimal, octal and hex IPv4 forms. Doing
  // it here as well keeps direct address checks safe for non-URL callers.
  if (isIP(host) === 0 && /^[0-9a-fx.]+$/i.test(host)) {
    try {
      const canonical = new URL(`http://${host}/`).hostname
      if (isIP(canonical) !== 0) host = canonical
    } catch {
      // Not a legacy numeric address; continue with the hostname checks below.
    }
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.corp') ||
    host.endsWith('.home.arpa')
  ) {
    return true
  }

  const ipVersion = isIP(host)
  if (ipVersion === 4) {
    return PRIVATE_IPV4.check(host, 'ipv4')
  }
  if (ipVersion === 6) {
    // The block list covers IPv4-mapped, IPv4-compatible, NAT64, 6to4 and
    // Teredo prefixes so embedded loopback/private targets cannot slip through.
    return PRIVATE_IPV6.check(host, 'ipv6')
  }

  if (/^[0-9.]+$/.test(host)) return true
  return false
}

/**
 * Validates the scheme, credentials and literal host of feed and enclosure
 * URLs. Hostnames are resolved separately by {@link resolvePublicHttpUrl} at
 * fetch time so every redirect target gets the same private-address check.
 */
export function assertPublicHttpUrl(value: string, label = 'URL'): URL {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new BadRequestException(`Invalid ${label}`)
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException(`${label} must use http or https`)
  }
  if (url.username || url.password) {
    throw new BadRequestException(`${label} must not contain credentials`)
  }
  if (isPrivateAddress(url.hostname)) {
    throw new BadRequestException(`${label} must not target a private or local address`)
  }

  return url
}

function literalAddress(hostname: string): LookupAddress | null {
  const host = normalizeHostname(hostname)
  const version = isIP(host)
  return version === 4 || version === 6 ? { address: host, family: version } : null
}

const lookupHost: HostResolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true })

/**
 * Resolves a URL host and rejects every answer that is not a public unicast
 * address. Callers should use the returned addresses to pin the connection so
 * a second DNS lookup cannot rebind to a private target.
 */
export async function resolvePublicHttpUrl(
  value: string,
  label = 'URL',
  resolver: HostResolver = lookupHost,
): Promise<ResolvedHttpUrl> {
  const url = assertPublicHttpUrl(value, label)
  const literal = literalAddress(url.hostname)
  if (literal) return { url, addresses: [literal] }

  let addresses: LookupAddress[]
  try {
    addresses = await resolver(normalizeHostname(url.hostname))
  } catch {
    throw new BadGatewayException(`${label} host could not be resolved`)
  }

  if (addresses.length === 0) {
    throw new BadGatewayException(`${label} host could not be resolved`)
  }
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new BadRequestException(`${label} must not resolve to a private or local address`)
  }

  return { url, addresses }
}

function createPinnedLookup(addresses: LookupAddress[]): LookupFunction {
  return (hostname, options, callback) => {
    const family = options.family === 4 || options.family === 6 ? options.family : 0
    const eligible = addresses.filter((entry) => family === 0 || entry.family === family)

    if (eligible.length === 0) {
      const error: NodeJS.ErrnoException = new Error(`No validated address for ${hostname}`)
      error.code = 'ENOTFOUND'
      callback(error, '')
      return
    }

    if (options.all) {
      callback(null, eligible)
      return
    }
    callback(null, eligible[0].address, eligible[0].family)
  }
}

export type RssItem = FeedItem

/** Parses RSS 2.0, Atom and RSS 1.0 documents into a bounded item list. */
export function parseRssItems(xml: string): FeedItem[] {
  let document: unknown
  try {
    document = xmlParser.parse(xml)
  } catch {
    throw new BadRequestException('RSS feed is not valid XML')
  }

  const root = asRecord(document)
  if (!root) throw new BadRequestException('RSS feed is empty')

  const rss = asRecord(root.rss)
  const channel = rss ? asRecord(rss.channel) : null
  const atom = asRecord(root.feed)
  const rdf = asRecord(root['rdf:RDF'])

  const rawItems = channel
    ? toArray(channel.item)
    : atom
      ? toArray(atom.entry)
      : rdf
        ? toArray(rdf.item)
        : []

  const items: FeedItem[] = []
  const seen = new Set<string>()

  for (const raw of rawItems) {
    if (items.length >= MAX_FEED_ITEMS) break
    const item = asRecord(raw)
    if (!item) continue
    const enclosure = enclosureUrlOf(item)
    if (!enclosure) continue

    let enclosureUrl: string
    if (parseMagnet(enclosure)) {
      enclosureUrl = enclosure.slice(0, 4096)
    } else {
      try {
        enclosureUrl = assertPublicHttpUrl(enclosure, 'RSS enclosure URL').toString()
      } catch {
        continue
      }
    }

    if (seen.has(enclosureUrl)) continue
    seen.add(enclosureUrl)

    items.push({
      title: (textOf(item.title) ?? 'Untitled').slice(0, 300),
      enclosureUrl,
      guid: textOf(item.guid) ?? textOf(item.id) ?? linkOf(item),
      pubDate: textOf(item.pubDate) ?? textOf(item.published) ?? textOf(item.updated),
    })
  }

  return items
}

interface BodyStream extends AsyncIterable<Buffer | string> {
  destroy?: () => void
}

/** Reads a response stream and stops as soon as the byte cap is exceeded. */
export async function readBodyWithLimitBuffer(source: BodyStream, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0

  try {
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.byteLength
      if (total > limit) {
        source.destroy?.()
        throw new BadGatewayException('Response body is too large')
      }
      chunks.push(buffer)
    }
  } catch (error) {
    if (error instanceof BadGatewayException) throw error
    throw new BadGatewayException('Response body could not be read')
  }

  return Buffer.concat(chunks)
}

/** Reads a response stream and stops as soon as the byte cap is exceeded. */
export async function readBodyWithLimit(source: BodyStream, limit: number): Promise<string> {
  return (await readBodyWithLimitBuffer(source, limit)).toString('utf8')
}

function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    const first = value[0]?.trim()
    return first ? first : null
  }
  const text = value?.trim()
  return text ? text : null
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

function requestFeed(
  target: ResolvedHttpUrl,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<IncomingMessage> {
  const headers = {
    'user-agent': env.BANGUMI_USER_AGENT,
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1',
    'accept-encoding': 'identity',
  }
  const proxy = proxyUrlFor(target.url)
  if (proxy) return requestFeedThroughProxy(target, proxy, headers, timeoutMs)

  const send = target.url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const request = send(
      target.url,
      {
        method: 'GET',
        headers,
        lookup: createPinnedLookup(target.addresses),
        signal: AbortSignal.timeout(timeoutMs),
      },
      resolve,
    )
    request.once('error', reject)
    request.end()
  })
}

function proxyPort(proxy: URL): number {
  return Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80))
}

function requestFeedThroughProxy(
  target: ResolvedHttpUrl,
  proxy: URL,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<IncomingMessage> {
  const sendProxy = proxy.protocol === 'https:' ? httpsRequest : httpRequest
  const authorization = proxyAuthorization(proxy)
  const proxyHeaders = authorization ? { 'proxy-authorization': authorization } : undefined

  // Plain HTTP can be sent as an absolute URL to the proxy.
  if (target.url.protocol === 'http:') {
    return new Promise((resolve, reject) => {
      const request = sendProxy(
        {
          host: proxy.hostname,
          port: proxyPort(proxy),
          method: 'GET',
          path: target.url.toString(),
          headers: { ...headers, host: target.url.host, ...proxyHeaders },
          signal: AbortSignal.timeout(timeoutMs),
        },
        resolve,
      )
      request.once('error', reject)
      request.end()
    })
  }

  const targetPort = Number(target.url.port || 443)
  const connectHost = target.url.hostname
  const authority = connectHost

  return new Promise((resolve, reject) => {
    let tlsSocket: ReturnType<typeof tlsConnect> | null = null
    let responded = false
    const deadline = setTimeout(() => {
      const error = new Error('RSS feed proxy request timed out')
      error.name = 'TimeoutError'
      tlsSocket?.destroy(error)
      connect.destroy(error)
      if (!responded) {
        responded = true
        reject(error)
      }
    }, timeoutMs)

    const fail = (error: Error | BadGatewayException): void => {
      if (responded) return
      responded = true
      clearTimeout(deadline)
      reject(error)
    }

    const done = (response: IncomingMessage): void => {
      if (responded) return
      responded = true
      const clear = (): void => clearTimeout(deadline)
      response.once('end', clear)
      response.once('close', clear)
      response.once('error', clear)
      resolve(response)
    }

    const connect = sendProxy(
      {
        host: proxy.hostname,
        port: proxyPort(proxy),
        method: 'CONNECT',
        path: `${authority}:${targetPort}`,
        headers: {
          host: `${connectHost}:${targetPort}`,
          ...proxyHeaders,
        },
      },
      undefined,
    )
    connect.setTimeout(timeoutMs, () => {
      const error = new Error('RSS feed proxy connect timed out')
      error.name = 'TimeoutError'
      connect.destroy(error)
      fail(error)
    })
    connect.once('error', fail)
    connect.once('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        fail(new BadGatewayException('RSS feed proxy refused the connection'))
        return
      }

      tlsSocket = tlsConnect({ socket, servername: connectHost }, () => {
        const requestPath = `${target.url.pathname || '/'}${target.url.search}`
        const requestHeaders = [
          `GET ${requestPath} HTTP/1.1`,
          `Host: ${target.url.host}`,
          `User-Agent: ${headers['user-agent']}`,
          `Accept: ${headers.accept}`,
          `Accept-Encoding: ${headers['accept-encoding']}`,
          'Connection: close',
          '',
          '',
        ].join('\r\n')
        tlsSocket?.setTimeout(timeoutMs, () => {
          const error = new Error('RSS feed proxy response timed out')
          error.name = 'TimeoutError'
          tlsSocket?.destroy(error)
        })
        tlsSocket?.write(requestHeaders)
        if (tlsSocket) {
          void proxyResponse(tlsSocket).then(done).catch(fail)
        }
      })
      tlsSocket.once('error', fail)
    })
    connect.end()
  })
}

export interface PublicHttpBufferResult {
  url: string
  buffer: Buffer
  contentType: string | null
}

/**
 * Fetches a public HTTP(S) resource with DNS validation, redirect checks, and
 * a hard byte cap. The backend uses this for torrent files so the downloader
 * never has to reach the feed origin.
 */
export async function fetchPublicHttpBuffer(
  rawUrl: string,
  options: { maxBytes: number; timeoutMs?: number; label?: string },
): Promise<PublicHttpBufferResult> {
  const label = options.label ?? 'URL'
  let target = await resolvePublicHttpUrl(rawUrl, label)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await requestFeed(target, options.timeoutMs)
    const status = response.statusCode ?? 0

    if (status >= 300 && status < 400) {
      response.resume()
      const location = headerValue(response.headers.location)
      if (!location) {
        throw new BadGatewayException(`${label} redirect is missing a Location header`)
      }
      let next: URL
      try {
        next = new URL(location, target.url)
      } catch {
        throw new BadGatewayException(`${label} redirect is invalid`)
      }
      target = await resolvePublicHttpUrl(next.toString(), `${label} redirect`)
      continue
    }

    if (status < 200 || status >= 300) {
      response.resume()
      throw new BadGatewayException(`${label} request failed with status ${status}`)
    }

    const declaredLength = Number(headerValue(response.headers['content-length']) ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
      response.destroy()
      throw new BadGatewayException(`${label} is too large`)
    }

    const buffer = await readBodyWithLimitBuffer(response, options.maxBytes)
    return {
      url: target.url.toString(),
      buffer,
      contentType: headerValue(response.headers['content-type']),
    }
  }

  throw new BadGatewayException(`${label} redirected too many times`)
}

@Injectable()
export class RssService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(JOBS_PORT) private readonly jobs: JobsPort,
    private readonly catalog: CatalogImportService,
  ) {}

  async syncFeed(feedId?: string, limit?: number): Promise<RssSyncSummary> {
    const feeds = feedId
      ? [await this.getFeedOrThrow(feedId)]
      : await this.prisma.rssFeed.findMany({
          where: { active: true },
          orderBy: { createdAt: 'asc' },
        })

    const results: RssSyncFeedResult[] = []
    for (const feed of feeds) {
      results.push(await this.syncSingleFeed(feed, limit))
    }

    const summary: RssSyncSummary = {
      feeds: results,
      created: results.reduce((total, result) => total + result.created, 0),
      skipped: results.reduce((total, result) => total + result.skipped, 0),
      review: results.reduce((total, result) => total + result.review, 0),
      failed: results.reduce((total, result) => total + result.failed, 0),
    }

    const failure = feedId ? results[0]?.error : undefined
    if (failure) {
      throw new BadGatewayException({
        statusCode: 502,
        error: 'Bad Gateway',
        message: 'RSS feed sync failed',
        feedId,
        reason: failure,
      })
    }

    return summary
  }

  private async getFeedOrThrow(feedId: string): Promise<RssFeed> {
    const feed = await this.prisma.rssFeed.findUnique({ where: { id: feedId } })
    if (!feed) throw new NotFoundException('RSS feed not found')
    return feed
  }

  private async syncSingleFeed(feed: RssFeed, limit?: number): Promise<RssSyncFeedResult> {
    let created = 0
    let skipped = 0
    let review = 0
    let failed = 0

    try {
      const allItems = await this.fetchFeedItems(feed.url)
      const items =
        limit && limit > 0 ? allItems.slice(0, Math.min(limit, MAX_FEED_ITEMS)) : allItems

      for (const item of items) {
        const outcome = await this.processFeedItem(feed, item)
        if (outcome === 'created') created += 1
        else if (outcome === 'review') review += 1
        else if (outcome === 'failed') failed += 1
        else skipped += 1
      }

      await this.prisma.rssFeed.update({
        where: { id: feed.id },
        data: { lastSyncAt: new Date(), lastError: null },
      })

      return {
        feedId: feed.id,
        feedName: feed.name,
        created,
        skipped,
        review,
        failed,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'RSS sync failed'
      await this.prisma.rssFeed
        .update({
          where: { id: feed.id },
          data: { lastError: message.slice(0, 500) },
        })
        .catch(() => undefined)

      return {
        feedId: feed.id,
        feedName: feed.name,
        created,
        skipped,
        review,
        failed,
        error: message,
      }
    }
  }

  private parseItemDate(value: string | null): Date | null {
    if (!value) return null
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }

  private async processFeedItem(
    feed: RssFeed,
    item: FeedItem,
  ): Promise<'created' | 'skipped' | 'review' | 'failed'> {
    const pubDate = this.parseItemDate(item.pubDate)

    let rssItem = await this.prisma.rssItem.findUnique({
      where: { enclosureUrl: item.enclosureUrl },
    })
    if (rssItem && rssItem.feedId !== feed.id) {
      // The same enclosure is already tracked by another feed.
      return 'skipped'
    }
    if (rssItem?.state === 'IGNORED') {
      // The operator deleted the task or ignored the item. Keep it ignored
      // instead of recreating the download and re-adding the torrent.
      return 'skipped'
    }
    if (
      rssItem?.state === 'NEEDS_REVIEW' &&
      rssItem.error?.startsWith(DUPLICATE_BOUND_ERROR_PREFIX) === true
    ) {
      // A duplicate torrent bound to another anime/episode stays in review
      // instead of being recreated and re-deduplicated on every RSS sync.
      return 'review'
    }
    if (rssItem?.state === 'TASK_CREATED') {
      const task = rssItem.taskId
        ? await this.prisma.downloadTask.findUnique({ where: { id: rssItem.taskId } })
        : null
      if (task) return 'skipped'
      await this.prisma.rssItem.update({
        where: { id: rssItem.id },
        data: { state: 'PENDING', taskId: null, error: null },
      })
    }

    const parsed = parseRelease(item.title)

    if (!rssItem) {
      try {
        rssItem = await this.prisma.rssItem.create({
          data: {
            feedId: feed.id,
            guid: item.guid,
            enclosureUrl: item.enclosureUrl,
            title: item.title,
            pubDate,
          },
        })
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        rssItem = await this.prisma.rssItem.findUnique({
          where: { enclosureUrl: item.enclosureUrl },
        })
        if (!rssItem || rssItem.feedId !== feed.id || rssItem.state === 'TASK_CREATED') {
          return 'skipped'
        }
      }
    }

    const displayTitle = parsed ? releaseDisplayTitle(parsed) : null
    const baseData = {
      parsedTitle: displayTitle,
      season: parsed?.season ?? null,
      episode: parsed?.episode ?? null,
      group: parsed?.group ?? null,
      resolution: parsed?.resolution ?? null,
    }

    if (!parsed) {
      await this.prisma.rssItem.update({
        where: { id: rssItem.id },
        data: {
          ...baseData,
          state: 'NEEDS_REVIEW',
          error: 'Could not parse release name',
        },
      })
      return 'review'
    }

    const admission = admitRelease(parsed)
    if (admission.action !== 'import') {
      await this.prisma.rssItem.update({
        where: { id: rssItem.id },
        data: {
          ...baseData,
          state: 'NEEDS_REVIEW',
          error: admission.reason.slice(0, 500),
        },
      })
      return 'review'
    }

    await this.prisma.rssItem.update({
      where: { id: rssItem.id },
      data: {
        ...baseData,
        state: 'PENDING',
        error: null,
      },
    })

    try {
      let animeId = feed.animeId
      let episodeMismatch = false
      if (animeId) {
        const bound = await this.prisma.anime.findUnique({
          where: { id: animeId },
          select: { id: true },
        })
        if (!bound) throw new Error('The anime bound to this feed no longer exists')
      } else {
        const resolved = await matchReleaseWithFallback(
          parsed,
          (title, options) => this.catalog.resolveByTitle(title, options),
          {
            allowImport: feed.autoImport,
            year: parsed.year,
            season: parsed.season,
            episode: admission.episode,
            episodeOffset: feed.episodeOffset,
          },
        )
        if (!resolved) {
          await this.prisma.rssItem.update({
            where: { id: rssItem.id },
            data: {
              ...baseData,
              state: 'NEEDS_REVIEW',
              error: `Could not match "${releaseDisplayTitle(parsed)}" to an anime`,
            },
          })
          return 'review'
        }
        animeId = resolved.animeId
        episodeMismatch = Boolean(resolved.episodeMismatch)
        if (feed.kind === 'SINGLE' && !feed.animeId) {
          feed.animeId = animeId
          await this.prisma.rssFeed.update({
            where: { id: feed.id },
            data: { animeId },
          })
        }
      }

      const anime = await this.prisma.anime.findUnique({
        where: { id: animeId },
        select: {
          titleCn: true,
          titleJa: true,
          titleRomaji: true,
          episodeOffset: true,
          totalEpisodes: true,
        },
      })
      if (!anime) throw new Error('The matched anime no longer exists')

      // A per-feed offset is an explicit single-feed override. Otherwise use
      // the reusable per-anime mapping that was saved from a review bind.
      const episodeNumber = resolveEpisodeNumber(
        admission.episode,
        parsed.season,
        animeSeason([anime.titleCn, anime.titleJa, anime.titleRomaji]),
        anime.totalEpisodes,
        feed.episodeOffset,
        anime.episodeOffset,
      )
      const rangeReason = episodeRangeReviewReason(
        anime.titleCn,
        episodeNumber,
        anime.totalEpisodes,
      )
      if (rangeReason || episodeMismatch) {
        await this.prisma.rssItem.update({
          where: { id: rssItem.id },
          data: {
            ...baseData,
            state: 'NEEDS_REVIEW',
            error: episodeMismatch
              ? `Could not choose a local season for episode ${admission.episode}; bind it manually or set an episode offset`
              : rangeReason,
          },
        })
        return 'review'
      }

      const episode = await this.catalog.ensureEpisode(animeId, episodeNumber, {
        airDate: pubDate,
      })
      const magnet = parseMagnet(item.enclosureUrl)
      const existingTask = magnet
        ? await this.prisma.downloadTask.findUnique({
            where: { infohash: magnet.infohash },
          })
        : await this.prisma.downloadTask.findUnique({
            where: { sourceUrl: item.enclosureUrl },
          })

      if (existingTask) {
        if (
          (existingTask.state === 'FAILED' || existingTask.state === 'QUEUED') &&
          !existingTask.animeId &&
          !existingTask.episodeId
        ) {
          await this.prisma.downloadTask.update({
            where: { id: existingTask.id },
            data: {
              animeId,
              episodeId: episode.id,
              matchedEpisode: episodeNumber,
              matchConfidence: 1,
              matchSource: 'RSS_BOUND',
              needsReview: false,
              error: null,
            },
          })
        }
        if (existingTask.state === 'FAILED' || existingTask.state === 'QUEUED') {
          try {
            await this.jobs.enqueueAcquire(existingTask.id)
          } catch (error) {
            const message =
              error instanceof Error ? error.message : 'Failed to enqueue acquisition job'
            await this.prisma.rssItem.update({
              where: { id: rssItem.id },
              data: { ...baseData, state: 'FAILED', error: message.slice(0, 500) },
            })
            return 'failed'
          }
        }
        await this.prisma.rssItem.update({
          where: { id: rssItem.id },
          data: {
            ...baseData,
            animeId,
            episodeId: episode.id,
            taskId: existingTask.id,
            state: 'TASK_CREATED',
            matchConfidence: 1,
            error: null,
          },
        })
        return 'skipped'
      }

      let task
      try {
        task = await this.prisma.downloadTask.create({
          data: {
            title: item.title,
            magnet: magnet ? item.enclosureUrl : null,
            sourceUrl: magnet ? null : item.enclosureUrl,
            infohash: magnet?.infohash ?? null,
            animeId,
            episodeId: episode.id,
            matchedEpisode: episodeNumber,
            matchConfidence: 1,
            matchSource: 'RSS_BOUND',
            needsReview: false,
            state: 'QUEUED',
          },
        })
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        const raced = magnet
          ? await this.prisma.downloadTask.findUnique({
              where: { infohash: magnet.infohash },
            })
          : await this.prisma.downloadTask.findUnique({
              where: { sourceUrl: item.enclosureUrl },
            })
        if (!raced) throw error
        task = raced
      }

      await this.prisma.rssItem.update({
        where: { id: rssItem.id },
        data: {
          ...baseData,
          animeId,
          episodeId: episode.id,
          taskId: task.id,
          state: 'TASK_CREATED',
          matchConfidence: 1,
          error: null,
        },
      })

      try {
        await this.jobs.enqueueAcquire(task.id)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to enqueue acquisition job'
        await this.prisma.downloadTask
          .update({
            where: { id: task.id },
            data: { state: 'FAILED', error: message.slice(0, 500) },
          })
          .catch(() => undefined)
        await this.prisma.rssItem.update({
          where: { id: rssItem.id },
          data: {
            ...baseData,
            animeId,
            episodeId: episode.id,
            taskId: task.id,
            state: 'FAILED',
            matchConfidence: 1,
            error: message.slice(0, 500),
          },
        })
        return 'failed'
      }

      return 'created'
    } catch (error) {
      const message = error instanceof Error ? error.message : 'RSS item processing failed'
      await this.prisma.rssItem
        .update({
          where: { id: rssItem.id },
          data: {
            ...baseData,
            state: 'FAILED',
            error: message.slice(0, 500),
          },
        })
        .catch(() => undefined)
      return 'failed'
    }
  }

  protected async fetchFeedItems(feedUrl: string): Promise<FeedItem[]> {
    const response = await this.fetchWithRedirects(feedUrl)
    const status = response.statusCode ?? 0
    if (status < 200 || status >= 300) {
      response.resume()
      throw new BadGatewayException(`RSS feed request failed with status ${status}`)
    }

    const contentLength = Number(headerValue(response.headers['content-length']) ?? 0)
    if (Number.isFinite(contentLength) && contentLength > MAX_FEED_BYTES) {
      response.destroy()
      throw new BadGatewayException('RSS feed is too large')
    }

    const body = await readBodyWithLimit(response, MAX_FEED_BYTES)
    return parseRssItems(body)
  }

  private async fetchWithRedirects(feedUrl: string): Promise<IncomingMessage> {
    let target = await resolvePublicHttpUrl(feedUrl, 'RSS feed URL')

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let response: IncomingMessage
      try {
        response = await requestFeed(target)
      } catch (error) {
        if (isTimeoutError(error)) {
          throw new BadGatewayException('RSS feed request timed out')
        }
        throw new BadGatewayException('RSS feed request failed')
      }

      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400) {
        response.resume()
        const location = headerValue(response.headers.location)
        if (!location) {
          throw new BadGatewayException('RSS feed redirect is missing a Location header')
        }

        let next: URL
        try {
          next = new URL(location, target.url)
        } catch {
          throw new BadGatewayException('RSS feed redirect is invalid')
        }

        target = await resolvePublicHttpUrl(next.toString(), 'RSS redirect URL')
        continue
      }

      return response
    }

    throw new BadGatewayException('RSS feed redirected too many times')
  }
}
