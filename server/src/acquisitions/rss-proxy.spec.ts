import { PassThrough } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { describe, expect, it } from 'vitest'
import { proxyAuthorization, proxyResponse, proxyUrlFor } from './rss-proxy'

describe('proxyUrlFor', () => {
  it('uses HTTPS_PROXY for https targets', () => {
    const proxy = proxyUrlFor(new URL('https://mikanani.me/RSS'), {
      HTTPS_PROXY: 'http://127.0.0.1:7993',
      NO_PROXY: 'localhost,127.0.0.1',
    })
    expect(proxy?.hostname).toBe('127.0.0.1')
    expect(proxy?.port).toBe('7993')
  })

  it('honors NO_PROXY suffixes', () => {
    const proxy = proxyUrlFor(new URL('https://mikanani.me/RSS'), {
      HTTPS_PROXY: 'http://127.0.0.1:7993',
      NO_PROXY: '.mikanani.me',
    })
    expect(proxy).toBeNull()
  })

  it('honors wildcard NO_PROXY entries', () => {
    const proxy = proxyUrlFor(new URL('https://sub.example.com/feed'), {
      HTTPS_PROXY: 'http://127.0.0.1:7993',
      NO_PROXY: '*.example.com',
    })
    expect(proxy).toBeNull()
  })

  it('matches IPv6 NO_PROXY entries', () => {
    const proxy = proxyUrlFor(new URL('http://[::1]/feed'), {
      HTTP_PROXY: 'http://127.0.0.1:7993',
      NO_PROXY: '[::1]',
    })
    expect(proxy).toBeNull()
  })

  it('ignores unsupported proxy schemes', () => {
    const proxy = proxyUrlFor(new URL('https://mikanani.me/RSS'), {
      HTTPS_PROXY: 'socks5://127.0.0.1:1080',
    })
    expect(proxy).toBeNull()
  })
})

describe('proxyAuthorization', () => {
  it('encodes proxy credentials', () => {
    expect(proxyAuthorization(new URL('http://user:pass@127.0.0.1:7993'))).toBe(
      `Basic ${Buffer.from('user:pass').toString('base64')}`,
    )
  })

  it('returns null without credentials', () => {
    expect(proxyAuthorization(new URL('http://127.0.0.1:7993'))).toBeNull()
  })
})

describe('proxyResponse', () => {
  it('parses a content-length response', async () => {
    const socket = new PassThrough()
    const responsePromise = proxyResponse(socket as unknown as TLSSocket)
    socket.write('HTTP/1.1 200 OK\r\nContent-Type: text/xml\r\nContent-Length: 5\r\n\r\nhello')
    const response = await responsePromise
    let body = ''
    for await (const chunk of response) body += chunk.toString()
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe('text/xml')
    expect(body).toBe('hello')
  })

  it('parses a chunked response', async () => {
    const socket = new PassThrough()
    const responsePromise = proxyResponse(socket as unknown as TLSSocket)
    socket.write(
      'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\ntest\r\n3\r\n123\r\n0\r\n\r\n',
    )
    const response = await responsePromise
    let body = ''
    for await (const chunk of response) body += chunk.toString()
    expect(body).toBe('test123')
  })

  it('exposes redirect headers', async () => {
    const socket = new PassThrough()
    const responsePromise = proxyResponse(socket as unknown as TLSSocket)
    socket.write(
      'HTTP/1.1 302 Found\r\nLocation: https://example.com/feed\r\nContent-Length: 0\r\n\r\n',
    )
    const response = await responsePromise
    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('https://example.com/feed')
  })

  it('rejects oversized headers', async () => {
    const socket = new PassThrough()
    const responsePromise = proxyResponse(socket as unknown as TLSSocket)
    socket.write(`HTTP/1.1 200 OK\r\nX-Long: ${'a'.repeat(70 * 1024)}`)
    await expect(responsePromise).rejects.toThrow('headers exceeded')
  })

  it('rejects oversized chunk declarations', async () => {
    const socket = new PassThrough()
    const responsePromise = proxyResponse(socket as unknown as TLSSocket)
    socket.write(
      'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1000000\r\n',
    )
    const response = await responsePromise
    await expect(
      (async () => {
        for await (const _chunk of response) {
          // consume
        }
      })(),
    ).rejects.toThrow('chunk exceeded')
  })
})
