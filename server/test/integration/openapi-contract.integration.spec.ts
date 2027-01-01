import { readFileSync } from 'node:fs'
import path from 'node:path'
import fastifyCookie from '@fastify/cookie'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { Role } from '@prisma/client'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'
import { parse } from 'yaml'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installBigIntJson } from '../../src/common/bigint'
import { PrismaExceptionFilter } from '../../src/common/prisma-exception.filter'
import { resetDatabase } from './helpers'

// Make the contract run deterministic even when a developer has a local
// server/.env with APP_MODE=local; all env-dependent modules are imported in
// beforeAll after these values are set.
process.env.APP_MODE = 'production'
process.env.COOKIE_SECURE = 'false'

type JsonRecord = Record<string, unknown>

interface OpenApiSchema {
  paths: Record<string, Record<string, OpenApiOperation>>
}
interface OpenApiOperation {
  responses?: Record<string, OpenApiResponse>
}
interface OpenApiResponse {
  content?: Record<string, { schema?: unknown }>
}

const OPENAPI_PATH = path.resolve(__dirname, '../../../docs/api/openapi.yaml')

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null
}

function loadDocument(): OpenApiSchema {
  const parsed: unknown = parse(readFileSync(OPENAPI_PATH, 'utf8'))
  const record = asRecord(parsed)
  const paths = asRecord(record?.paths)
  if (!record || !paths) throw new Error('OpenAPI document is malformed')
  return record as unknown as OpenApiSchema
}

function toJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toJsonSchema)
  const record = asRecord(value)
  if (!record) return value
  const copy: JsonRecord = {}
  for (const [key, entry] of Object.entries(record)) {
    if (key === 'nullable') continue
    copy[key] = toJsonSchema(entry)
  }
  if (record.nullable === true) {
    if (Array.isArray(copy.enum) && !copy.enum.includes(null)) {
      copy.enum = [...copy.enum, null]
    }
    if (typeof copy.type === 'string') {
      copy.type = [copy.type, 'null']
      return copy
    }
    if (Array.isArray(copy.type)) {
      if (!copy.type.includes('null')) copy.type = [...copy.type, 'null']
      return copy
    }
    return { anyOf: [copy, { type: 'null' }] }
  }
  return copy
}

const document = loadDocument()
const ajv = new Ajv({ allErrors: true, strict: false })
addFormats(ajv)
ajv.addSchema(toJsonSchema(document) as object, 'openapi.json')

function escapePointer(value: string): string {
  return value.replace(/~/g, '~0').replace(/\//g, '~1')
}

function responseSchema(method: string, pathTemplate: string, status: number): unknown {
  const operation = document.paths[pathTemplate]?.[method.toLowerCase()]
  if (!operation) throw new Error(`OpenAPI operation not found: ${method} ${pathTemplate}`)
  const response = operation.responses?.[String(status)] ?? operation.responses?.default
  return response?.content?.['application/json']?.schema
}

export function assertOpenApiResponse(
  method: string,
  pathTemplate: string,
  status: number,
  body: unknown,
): void {
  const schema = responseSchema(method, pathTemplate, status)
  if (!schema) {
    expect(body).toBeUndefined()
    return
  }
  const pointer = `#/paths/${escapePointer(pathTemplate)}/${method.toLowerCase()}/responses/${status}/content/application~1json/schema`
  const validate = ajv.compile({ $ref: `openapi.json${pointer}` })
  if (!validate(body)) {
    throw new Error(
      `OpenAPI contract mismatch for ${method} ${pathTemplate} ${status}: ` +
        ajv.errorsText(validate.errors, { separator: '; ' }),
    )
  }
}

describe('runtime OpenAPI response contract', () => {
  let app: NestFastifyApplication
  let prisma: {
    user: {
      create: (input: { data: Record<string, unknown> }) => Promise<{ id: string }>
    }
    anime: {
      create: (input: { data: Record<string, unknown> }) => Promise<{ id: string; slug: string }>
    }
    episode: {
      create: (input: { data: Record<string, unknown> }) => Promise<{ id: string }>
    }
    rssFeed: {
      create: (input: { data: Record<string, unknown> }) => Promise<{ id: string }>
    }
    rssItem: {
      create: (input: { data: Record<string, unknown> }) => Promise<{ id: string }>
    }
  }
  let passwordHash = ''
  let cookie = ''
  let animeId = ''
  let episodeOneId = ''
  let episodeTwoId = ''
  let rssItemId = ''

  beforeAll(async () => {
    installBigIntJson()
    const { AppModule } = await import('../../src/app.module')
    const { PrismaService } = await import('../../src/prisma/prisma.service')
    const { AuthService } = await import('../../src/auth/auth.service')

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.register(fastifyCookie)
    app.setGlobalPrefix('api')
    app.useGlobalFilters(new PrismaExceptionFilter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()

    prisma = app.get(PrismaService) as unknown as typeof prisma
    const auth = app.get(AuthService) as { hashPassword: (password: string) => Promise<string> }
    passwordHash = await auth.hashPassword('contract-password-123')
  })

  afterAll(async () => {
    await app?.close()
  })

  beforeEach(async () => {
    await resetDatabase(prisma as never)
    cookie = ''
    const admin = await prisma.user.create({
      data: {
        username: 'contract-admin',
        name: 'Contract Admin',
        passwordHash,
        role: Role.ADMIN,
      },
    })
    expect(admin.id).toBeTruthy()

    const anime = await prisma.anime.create({
      data: {
        slug: 'contract-anime',
        titleCn: '契约动画',
        titleJa: '契約アニメ',
        titleRomaji: 'Contract Anime',
        synopsis: 'Runtime OpenAPI contract fixture.',
        year: 2026,
        season: 'SPRING',
        status: 'AIRING',
        weekday: 3,
        airTime: '22:00',
        totalEpisodes: 12,
        airedEpisodes: 2,
        studio: 'Contract Studio',
        source: 'ORIGINAL',
        rating: 8.2,
        rank: 10,
        votes: 120,
        genres: ['测试'],
      },
    })
    animeId = anime.id

    const episodeOne = await prisma.episode.create({
      data: {
        animeId,
        number: 1,
        sort: 1,
        title: '第一话',
        titleJa: '第一話',
        durationSec: 1440,
        mediaSource: {
          create: {
            state: 'READY',
            hlsPath: 'hls/contract-anime/episode-1/master.m3u8',
            directPath: null,
            width: 1280,
            height: 720,
            bitrateKbps: 2000,
            subtitleTracks: [],
          },
        },
      },
    })
    episodeOneId = episodeOne.id

    const episodeTwo = await prisma.episode.create({
      data: {
        animeId,
        number: 2,
        sort: 2,
        title: '第二话',
        titleJa: '第二話',
        durationSec: 1440,
      },
    })
    episodeTwoId = episodeTwo.id

    const feed = await prisma.rssFeed.create({
      data: {
        name: 'Contract Feed',
        url: 'https://example.com/contract-feed.xml',
        kind: 'AGGREGATE',
        autoImport: true,
        episodeOffset: 0,
      },
    })
    const rssItem = await prisma.rssItem.create({
      data: {
        feedId: feed.id,
        title: 'Contract Release - 02 [1080p]',
        enclosureUrl: 'magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        parsedTitle: 'Contract Release',
        episode: 2,
        state: 'NEEDS_REVIEW',
        error: 'Needs manual binding',
      },
    })
    rssItemId = rssItem.id
  })

  function inject(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    options: { payload?: unknown; withAuth?: boolean; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { ...(options.headers ?? {}) }
    if (options.withAuth !== false && cookie) headers.cookie = cookie
    return app.inject({
      method,
      url,
      payload: options.payload as never,
      headers,
    })
  }

  function expectContract(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    pathTemplate: string,
    status: number,
    response: Awaited<ReturnType<typeof inject>>,
  ): unknown {
    expect(response.statusCode, `${method} ${pathTemplate}: ${response.body}`).toBe(status)
    if (status === 204 || response.body.length === 0) return undefined
    const body: unknown = JSON.parse(response.body)
    assertOpenApiResponse(method, pathTemplate, status, body)
    return body
  }

  async function loginAdmin(): Promise<unknown> {
    const response = await inject('POST', '/api/auth/login', {
      payload: { username: 'contract-admin', password: 'contract-password-123' },
      withAuth: false,
    })
    const body = expectContract('POST', '/api/auth/login', 200, response)
    const setCookie = response.headers['set-cookie']
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie
    if (typeof raw !== 'string') throw new Error('Login did not return a session cookie')
    cookie = raw.split(';')[0] ?? ''
    return body
  }

  it('validates health and auth config/login/me/verify responses', async () => {
    const health = await inject('GET', '/api/health', { withAuth: false })
    expectContract('GET', '/api/health', 200, health)

    const config = await inject('GET', '/api/auth/config', { withAuth: false })
    expectContract('GET', '/api/auth/config', 200, config)

    await loginAdmin()
    const me = await inject('GET', '/api/auth/me')
    expectContract('GET', '/api/auth/me', 200, me)
    const verify = await inject('GET', '/api/auth/verify')
    expect(verify.statusCode).toBe(204)
  })

  it('validates catalog list, detail, episodes, calendar, and genres', async () => {
    expectContract('GET', '/api/anime', 200, await inject('GET', '/api/anime?pageSize=10'))
    expectContract(
      'GET',
      '/api/anime/{slug}',
      200,
      await inject('GET', '/api/anime/contract-anime'),
    )
    expectContract(
      'GET',
      '/api/anime/{slug}/episodes',
      200,
      await inject('GET', '/api/anime/contract-anime/episodes'),
    )
    expectContract('GET', '/api/anime/calendar', 200, await inject('GET', '/api/anime/calendar'))
    expectContract('GET', '/api/anime/genres', 200, await inject('GET', '/api/anime/genres'))
  })

  it('validates library and progress responses', async () => {
    await loginAdmin()
    expectContract('GET', '/api/library', 200, await inject('GET', '/api/library'))
    expectContract(
      'PUT',
      '/api/library/{animeId}',
      200,
      await inject('PUT', `/api/library/${animeId}`, { payload: { status: 'WATCHING' } }),
    )
    expectContract('GET', '/api/library', 200, await inject('GET', '/api/library'))
    expectContract(
      'GET',
      '/api/library/continue',
      200,
      await inject('GET', '/api/library/continue'),
    )
    expectContract('GET', '/api/library/stats', 200, await inject('GET', '/api/library/stats'))
    expectContract(
      'PUT',
      '/api/progress/{episodeId}',
      200,
      await inject('PUT', `/api/progress/${episodeOneId}`, {
        payload: {
          positionSec: 120,
          durationSec: 1440,
          completed: false,
          clientUpdatedAt: new Date().toISOString(),
        },
      }),
    )
  })

  it('validates playback ready and processing responses', async () => {
    await loginAdmin()
    expectContract(
      'GET',
      '/api/playback/anime/{slug}/episodes/{number}',
      200,
      await inject('GET', '/api/playback/anime/contract-anime/episodes/1'),
    )
    expectContract(
      'GET',
      '/api/playback/episodes/{episodeId}',
      200,
      await inject('GET', `/api/playback/episodes/${episodeOneId}`),
    )
    expectContract(
      'GET',
      '/api/playback/episodes/{episodeId}',
      200,
      await inject('GET', `/api/playback/episodes/${episodeTwoId}`),
    )
  })

  it('validates room create/list/get/join/messages/leave responses', async () => {
    await loginAdmin()
    const created = expectContract(
      'POST',
      '/api/rooms',
      201,
      await inject('POST', '/api/rooms', {
        payload: { episodeId: episodeOneId, name: 'Contract Room' },
      }),
    )
    const roomId = (asRecord(created)?.room as JsonRecord | undefined)?.id
    if (typeof roomId !== 'string') throw new Error('Room create response has no room id')

    expectContract('GET', '/api/rooms', 200, await inject('GET', '/api/rooms'))
    expectContract('GET', '/api/rooms/{id}', 200, await inject('GET', `/api/rooms/${roomId}`))
    expectContract(
      'POST',
      '/api/rooms/{id}/join',
      200,
      await inject('POST', `/api/rooms/${roomId}/join`),
    )
    expectContract(
      'POST',
      '/api/rooms/{id}/messages',
      201,
      await inject('POST', `/api/rooms/${roomId}/messages`, { payload: { body: 'hello' } }),
    )
    expectContract(
      'GET',
      '/api/rooms/{id}/messages',
      200,
      await inject('GET', `/api/rooms/${roomId}/messages`),
    )
    expectContract(
      'POST',
      '/api/rooms/{id}/leave',
      200,
      await inject('POST', `/api/rooms/${roomId}/leave`),
    )
  })

  it('validates admin task/feed/rss/stats/system status responses', async () => {
    await loginAdmin()
    expectContract('GET', '/api/admin/tasks', 200, await inject('GET', '/api/admin/tasks'))
    expectContract('GET', '/api/admin/feeds', 200, await inject('GET', '/api/admin/feeds'))
    expectContract(
      'POST',
      '/api/admin/feeds',
      201,
      await inject('POST', '/api/admin/feeds', {
        payload: {
          name: 'Contract Feed 2',
          url: 'https://example.com/contract-feed-2.xml',
          kind: 'AGGREGATE',
          autoImport: true,
          episodeOffset: 0,
        },
      }),
    )
    expectContract(
      'GET',
      '/api/admin/rss/items',
      200,
      await inject('GET', '/api/admin/rss/items?state=NEEDS_REVIEW&pageSize=20'),
    )
    expectContract(
      'POST',
      '/api/admin/rss/items/{id}/bind',
      200,
      await inject('POST', `/api/admin/rss/items/${rssItemId}/bind`, {
        payload: { animeId, episodeNumber: 2 },
      }),
    )
    expectContract('GET', '/api/admin/tasks', 200, await inject('GET', '/api/admin/tasks'))
    expectContract('GET', '/api/admin/stats', 200, await inject('GET', '/api/admin/stats'))
    expectContract(
      'GET',
      '/api/admin/system/status',
      200,
      await inject('GET', '/api/admin/system/status'),
    )
  })

  it('rejects a response that violates the OpenAPI schema', () => {
    expect(() =>
      assertOpenApiResponse('GET', '/api/health', 200, {
        status: 'ok',
        service: 'easybangumi-api',
      }),
    ).toThrow(/OpenAPI contract mismatch/)
  })
})
