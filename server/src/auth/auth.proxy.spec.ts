import Fastify from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'
import { parseTrustProxy } from '../common/env'

const app = Fastify({ trustProxy: 'loopback' })

app.get('/ip', async (request) => ({ ip: request.ip }))

afterAll(async () => {
  await app.close()
})

describe('TRUST_PROXY configuration', () => {
  it('defaults to loopback', () => {
    expect(parseTrustProxy('')).toBe('loopback')
    expect(parseTrustProxy('loopback')).toBe('loopback')
  })

  it('rejects trusting every proxy address', () => {
    expect(() => parseTrustProxy('true')).toThrow(/X-Forwarded-For/)
    expect(() => parseTrustProxy('0.0.0.0/0')).toThrow(/trusts every address/)
  })

  it('accepts explicit proxy addresses and CIDR ranges', () => {
    expect(parseTrustProxy('127.0.0.1,172.18.0.0/16')).toEqual([
      '127.0.0.1',
      '172.18.0.0/16',
    ])
  })
})

describe('proxy trust', () => {
  it('ignores a spoofed X-Forwarded-For header from a non-loopback peer', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '203.0.113.50',
      headers: { 'x-forwarded-for': '198.51.100.23' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ ip: '203.0.113.50' })
  })

  it('honors X-Forwarded-For from a trusted loopback proxy', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-for': '198.51.100.23' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ ip: '198.51.100.23' })
  })
})
