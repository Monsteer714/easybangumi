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
import { env } from '../common/env'
import { JOBS_PORT, type JobsPort } from '../jobs/contracts'
import { PrismaService } from '../prisma/prisma.service'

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

export interface RssItem {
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
  error?: string
}

export interface RssSyncSummary {
  feeds: RssSyncFeedResult[]
  created: number
  skipped: number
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

const lookupHost: HostResolver = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true })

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

/** Parses RSS 2.0, Atom and RSS 1.0 documents into a bounded item list. */
export function parseRssItems(xml: string): RssItem[] {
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

  const items: RssItem[] = []
  const seen = new Set<string>()

  for (const raw of rawItems) {
    if (items.length >= MAX_FEED_ITEMS) break
    const item = asRecord(raw)
    if (!item) continue
    const enclosure = enclosureUrlOf(item)
    if (!enclosure) continue

    let enclosureUrl: URL
    try {
      enclosureUrl = assertPublicHttpUrl(enclosure, 'RSS enclosure URL')
    } catch {
      continue
    }

    const normalized = enclosureUrl.toString()
    if (seen.has(normalized)) continue
    seen.add(normalized)

    items.push({
      title: (textOf(item.title) ?? 'Untitled').slice(0, 300),
      enclosureUrl: normalized,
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
export async function readBodyWithLimit(source: BodyStream, limit: number): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0

  try {
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.byteLength
      if (total > limit) {
        source.destroy?.()
        throw new BadGatewayException('RSS feed is too large')
      }
      chunks.push(buffer)
    }
  } catch (error) {
    if (error instanceof BadGatewayException) throw error
    throw new BadGatewayException('RSS feed could not be read')
  }

  return Buffer.concat(chunks).toString('utf8')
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
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  )
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

function requestFeed(target: ResolvedHttpUrl): Promise<IncomingMessage> {
  const send = target.url.protocol === 'https:' ? httpsRequest : httpRequest

  return new Promise((resolve, reject) => {
    const request = send(
      target.url,
      {
        method: 'GET',
        headers: {
          'user-agent': env.BANGUMI_USER_AGENT,
          accept:
            'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1',
          'accept-encoding': 'identity',
        },
        lookup: createPinnedLookup(target.addresses),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      resolve,
    )
    request.once('error', reject)
    request.end()
  })
}

@Injectable()
export class RssService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(JOBS_PORT) private readonly jobs: JobsPort,
  ) {}

  async syncFeed(feedId?: string): Promise<RssSyncSummary> {
    const feeds = feedId
      ? [await this.getFeedOrThrow(feedId)]
      : await this.prisma.rssFeed.findMany({
          where: { active: true },
          orderBy: { createdAt: 'asc' },
        })

    const results: RssSyncFeedResult[] = []
    for (const feed of feeds) {
      results.push(await this.syncSingleFeed(feed))
    }

    const summary: RssSyncSummary = {
      feeds: results,
      created: results.reduce((total, result) => total + result.created, 0),
      skipped: results.reduce((total, result) => total + result.skipped, 0),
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

  private async syncSingleFeed(feed: RssFeed): Promise<RssSyncFeedResult> {
    let created = 0
    let itemCount = 0

    try {
      const items = await this.fetchFeedItems(feed.url)
      itemCount = items.length
      const urls = items.map((item) => item.enclosureUrl)
      const existing = urls.length
        ? await this.prisma.downloadTask.findMany({
            where: { sourceUrl: { in: urls } },
            select: { sourceUrl: true },
          })
        : []

      const known = new Set(
        existing
          .map((task) => task.sourceUrl)
          .filter((sourceUrl): sourceUrl is string => typeof sourceUrl === 'string'),
      )

      for (const item of items) {
        if (known.has(item.enclosureUrl)) continue

        let task
        try {
          task = await this.prisma.downloadTask.create({
            data: {
              title: item.title,
              sourceUrl: item.enclosureUrl,
              state: 'QUEUED',
            },
          })
        } catch (error) {
          // Another sync may have inserted the same enclosure after our
          // read. Treat the unique constraint as an ordinary skip.
          if (isUniqueConstraintError(error)) {
            known.add(item.enclosureUrl)
            continue
          }
          throw error
        }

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
          throw error
        }
        known.add(item.enclosureUrl)
        created += 1
      }

      await this.prisma.rssFeed.update({
        where: { id: feed.id },
        data: { lastSyncAt: new Date(), lastError: null },
      })

      return {
        feedId: feed.id,
        feedName: feed.name,
        created,
        skipped: itemCount - created,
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
        skipped: 0,
        error: message,
      }
    }
  }

  protected async fetchFeedItems(feedUrl: string): Promise<RssItem[]> {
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
