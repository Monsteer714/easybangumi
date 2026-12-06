import fastifyCookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import { Role } from '@prisma/client'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../common/auth-user'
import { env } from '../common/env'
import { isMediaRequest, isPublicCoverRequest, registerMediaAuth } from './media-auth'

const member: AuthUser = {
  id: 'user-1',
  username: 'alice',
  name: 'Alice',
  role: Role.MEMBER,
}

const validateSession = vi.fn()
let app: FastifyInstance
let mediaRoot: string

beforeAll(async () => {
  mediaRoot = await mkdtemp(path.join(tmpdir(), 'easybangumi-media-auth-'))
  await writeFile(path.join(mediaRoot, 'episode.txt'), 'media-bytes')
  await mkdir(path.join(mediaRoot, 'covers'), { recursive: true })
  await writeFile(path.join(mediaRoot, 'covers', 'cover.jpg'), 'cover-bytes')

  app = Fastify()
  await app.register(fastifyCookie)
  registerMediaAuth(app, { validateSession })
  await app.register(fastifyStatic, {
    root: mediaRoot,
    prefix: '/media/',
    decorateReply: false,
  })
  app.get('/api/health', async () => ({ status: 'ok' }))
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await rm(mediaRoot, { recursive: true, force: true })
})

describe('media session guard', () => {
  it('matches only media paths', () => {
    expect(isMediaRequest('/media/episode.txt')).toBe(true)
    expect(isMediaRequest('/media/episode.txt?token=ignored')).toBe(true)
    expect(isMediaRequest('/media')).toBe(true)
    expect(isMediaRequest('/api/media')).toBe(false)
    expect(isMediaRequest('/api/health')).toBe(false)
    expect(isMediaRequest('/')).toBe(false)
  })

  it('treats only flat cover files as public', () => {
    expect(isPublicCoverRequest('/media/covers/bgm-554779.jpg')).toBe(true)
    expect(isPublicCoverRequest('/media/covers/bgm-554779.jpg?v=1')).toBe(true)
    expect(isPublicCoverRequest('/media/covers/nested/file.jpg')).toBe(false)
    expect(isPublicCoverRequest('/media/covers/../episode.txt')).toBe(false)
    expect(isPublicCoverRequest('/media/covers/%2e%2e/episode.txt')).toBe(false)
    expect(isPublicCoverRequest('/media/episode.txt')).toBe(false)
  })

  it('serves cover files without a session', async () => {
    const response = await app.inject({ method: 'GET', url: '/media/covers/cover.jpg' })

    expect(response.statusCode).toBe(200)
    expect(response.body).toBe('cover-bytes')
    expect(validateSession).not.toHaveBeenCalled()
  })

  it('returns 401 JSON without reading the file when the cookie is missing', async () => {
    const response = await app.inject({ method: 'GET', url: '/media/episode.txt' })

    expect(response.statusCode).toBe(401)
    expect(response.body).not.toContain('media-bytes')
    expect(response.json()).toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Authentication required',
    })
    expect(validateSession).not.toHaveBeenCalled()
  })

  it('returns 401 for an invalid session cookie', async () => {
    validateSession.mockResolvedValue(null)

    const response = await app.inject({
      method: 'GET',
      url: '/media/episode.txt',
      headers: { cookie: `${env.SESSION_COOKIE}=stale-token` },
    })

    expect(response.statusCode).toBe(401)
    expect(validateSession).toHaveBeenCalledWith('stale-token')
  })

  it('serves the file for a valid session cookie', async () => {
    validateSession.mockResolvedValue(member)

    const response = await app.inject({
      method: 'GET',
      url: '/media/episode.txt?v=1',
      headers: { cookie: `${env.SESSION_COOKIE}=valid-token` },
    })

    expect(response.statusCode).toBe(200)
    expect(response.body).toBe('media-bytes')
    expect(validateSession).toHaveBeenCalledWith('valid-token')
  })

  it('does not guard API or SPA routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' })

    expect(response.statusCode).toBe(200)
    expect(validateSession).not.toHaveBeenCalled()
  })
})
