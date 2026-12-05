import { Readable } from 'node:stream'
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import type { TLSSocket } from 'node:tls'

const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' }
const MAX_HEADER_BYTES = 64 * 1024
const MAX_BUFFER_BYTES = 6 * 1024 * 1024

class ProxyResponse extends Readable {
  statusCode = 0
  statusMessage = ''
  headers: IncomingHttpHeaders = {}

  private buffer = Buffer.alloc(0)
  private state: 'headers' | 'body' | 'done' = 'headers'
  private remaining = -1
  private chunked = false
  private chunkRemaining = 0
  private readonly readyPromise: Promise<void>
  private resolveReady!: () => void
  private rejectReady!: (error: Error) => void

  constructor(private readonly socket: TLSSocket) {
    super()
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.once('end', () => this.finish())
    socket.once('error', (error) => {
      this.rejectReady(error)
      this.destroy(error)
    })
    // Consumers observe errors through the async iterator; keep an internal
    // listener so a validation failure before the caller attaches one does not
    // surface as an uncaught stream error.
    this.once('error', () => undefined)
  }

  get ready(): Promise<void> {
    return this.readyPromise
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.socket.destroy()
    callback(error)
  }

  override _read(): void {
    // Data is pushed by the socket 'data' handler.
  }

  private fail(error: Error): void {
    this.rejectReady(error)
    this.destroy(error)
  }

  private parseHeaders(): void {
    const boundary = this.buffer.indexOf('\r\n\r\n')
    if (boundary === -1) {
      if (this.buffer.length > MAX_HEADER_BYTES) {
        this.fail(new Error('Proxy response headers exceeded the limit'))
      }
      return
    }
    if (boundary > MAX_HEADER_BYTES) {
      this.fail(new Error('Proxy response headers exceeded the limit'))
      return
    }

    const head = this.buffer.subarray(0, boundary).toString('latin1')
    this.buffer = this.buffer.subarray(boundary + 4)
    const lines = head.split('\r\n')
    const status = /^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s+(.*))?$/.exec(lines.shift() ?? '')
    this.statusCode = status ? Number(status[1]) : 0
    this.statusMessage = status?.[2] ?? ''

    for (const line of lines) {
      const separator = line.indexOf(':')
      if (separator <= 0) continue
      const name = line.slice(0, separator).trim().toLowerCase()
      const value = line.slice(separator + 1).trim()
      if (!name) continue
      const current = this.headers[name]
      if (current === undefined) this.headers[name] = value
      else if (Array.isArray(current)) current.push(value)
      else this.headers[name] = [current, value]
    }

    const encoding = this.headers['transfer-encoding']
    this.chunked = String(
      Array.isArray(encoding) ? encoding.join(',') : (encoding ?? ''),
    )
      .toLowerCase()
      .includes('chunked')
    const length = Number(this.headers['content-length'])
    this.remaining = Number.isFinite(length) && length >= 0 ? length : -1
    if (this.remaining > MAX_BUFFER_BYTES) {
      this.fail(new Error('Proxy response body exceeded the limit'))
      return
    }
    this.state = 'body'
    this.resolveReady()
  }

  private pushBody(): void {
    if (this.state !== 'body') return

    if (!this.chunked) {
      if (this.remaining >= 0) {
        if (this.remaining === 0) {
          this.finish()
          return
        }
        if (this.buffer.length > 0) {
          const take = Math.min(this.remaining, this.buffer.length)
          this.push(this.buffer.subarray(0, take))
          this.buffer = this.buffer.subarray(take)
          this.remaining -= take
          if (this.remaining === 0) this.finish()
        }
      } else if (this.buffer.length > 0) {
        this.push(this.buffer)
        this.buffer = Buffer.alloc(0)
      }
      return
    }

    while (this.state === 'body') {
      if (this.chunkRemaining === 0) {
        const lineEnd = this.buffer.indexOf('\r\n')
        if (lineEnd === -1) return
        const size = Number.parseInt(this.buffer.subarray(0, lineEnd).toString('latin1'), 16)
        if (!Number.isFinite(size) || size < 0) {
          this.fail(new Error('Invalid chunk size'))
          return
        }
        if (size > MAX_BUFFER_BYTES) {
          this.fail(new Error('Proxy response chunk exceeded the limit'))
          return
        }
        this.buffer = this.buffer.subarray(lineEnd + 2)
        if (size === 0) {
          this.finish()
          return
        }
        this.chunkRemaining = size
      }

      if (this.buffer.length < this.chunkRemaining + 2) return
      this.push(this.buffer.subarray(0, this.chunkRemaining))
      this.buffer = this.buffer.subarray(this.chunkRemaining + 2)
      this.chunkRemaining = 0
    }
  }

  private onData(chunk: Buffer): void {
    if (this.state === 'done') return
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.buffer.length > MAX_BUFFER_BYTES) {
      this.fail(new Error('Proxy response buffer exceeded the limit'))
      return
    }
    if (this.state === 'headers') this.parseHeaders()
    if (this.state === 'body') this.pushBody()
  }

  private finish(): void {
    if (this.state === 'done') return
    if (this.state === 'headers') {
      this.rejectReady(new Error('Proxy response ended before headers'))
    }
    this.state = 'done'
    if (this.headers['content-length'] === undefined && !this.chunked && this.buffer.length > 0) {
      this.push(this.buffer)
      this.buffer = Buffer.alloc(0)
    }
    this.push(null)
  }
}

export async function proxyResponse(socket: TLSSocket): Promise<IncomingMessage> {
  const response = new ProxyResponse(socket)
  await response.ready
  return response as unknown as IncomingMessage
}

function normalizedHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/^\./, '')
    .replace(/\.$/, '')
}

function noProxyMatches(target: URL, raw: string | undefined): boolean {
  if (!raw) return false
  const host = normalizedHost(target.hostname)
  const port = target.port || DEFAULT_PORTS[target.protocol] || ''
  for (const entry of raw.split(',')) {
    const value = entry.trim()
    if (!value) continue
    if (value === '*') return true
    const withoutPort = value.replace(/:\d+$/, '')
    const entryPort = value.slice(withoutPort.length + 1)
    if (entryPort && entryPort !== port) continue
    const wildcard = withoutPort.startsWith('*.')
    const candidate = normalizedHost(wildcard ? withoutPort.slice(2) : withoutPort)
    if (!candidate) continue
    if (wildcard) {
      if (host.endsWith(`.${candidate}`)) return true
    } else if (host === candidate || host.endsWith(`.${candidate}`)) {
      return true
    }
  }
  return false
}

/**
 * Selects a proxy for a URL using the conventional environment variables.
 * Returns null when the target is excluded by NO_PROXY or no proxy is set.
 */
export function proxyUrlFor(
  target: URL,
  env: NodeJS.ProcessEnv = process.env,
): URL | null {
  const noProxy = env.NO_PROXY ?? env.no_proxy
  if (noProxyMatches(target, noProxy)) return null

  const raw =
    target.protocol === 'https:'
      ? (env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy)
      : (env.HTTP_PROXY ?? env.http_proxy ?? env.HTTPS_PROXY ?? env.https_proxy)
  if (!raw?.trim()) return null

  try {
    const proxy = new URL(raw.trim())
    if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') return null
    if (!proxy.hostname) return null
    return proxy
  } catch {
    return null
  }
}

export function proxyAuthorization(proxy: URL): string | null {
  if (!proxy.username && !proxy.password) return null
  const username = decodeURIComponent(proxy.username)
  const password = decodeURIComponent(proxy.password)
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
}
