import 'reflect-metadata'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { AnimeStatus } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CatalogController } from './catalog.controller'
import { CatalogService, type AnimeListResult, type AnimeUpdatesPage } from './catalog.service'

const listResult: AnimeListResult = {
  items: [
    {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: "Frieren: Beyond Journey's End",
      coverPath: '/media/covers/frieren.jpg',
      bannerCoverPath: '/media/covers/frieren-banner.jpg',
      year: 2023,
      season: 'FALL',
      status: AnimeStatus.FINISHED,
      weekday: 5,
      airTime: '23:00',
      totalEpisodes: 28,
      airedEpisodes: 28,
      studio: 'MADHOUSE',
      source: '漫画改',
      rating: 8.5,
      rank: 10,
      votes: 100,
      tags: [],
      genres: ['奇幻'],
      episodeCount: 28,
    },
  ],
  total: 1,
  page: 1,
  pageSize: 48,
}

const list = vi.fn(async (): Promise<AnimeListResult> => listResult)
const updates = vi.fn(async (): Promise<AnimeUpdatesPage> => ({ items: [], nextCursor: null }))
let app: NestFastifyApplication

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [CatalogController],
    providers: [{ provide: CatalogService, useValue: { list, updates } }],
  }).compile()

  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  app.setGlobalPrefix('api')
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
})

afterAll(async () => {
  await app.close()
})

describe('GET /api/anime', () => {
  it('serializes bannerCoverPath so the homepage hero never downgrades silently', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/anime?pageSize=48' })

    expect(response.statusCode).toBe(200)
    const payload = response.json() as AnimeListResult
    expect(Object.hasOwn(payload.items[0] ?? {}, 'bannerCoverPath')).toBe(true)
    expect(payload.items[0]).toMatchObject({
      slug: 'frieren',
      coverPath: '/media/covers/frieren.jpg',
      bannerCoverPath: '/media/covers/frieren-banner.jpg',
    })
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 48 }))
  })
})

describe('GET /api/anime/updates', () => {
  it('returns the updates page and passes parsed query params to the service', async () => {
    const page: AnimeUpdatesPage = { items: [], nextCursor: 'next-page' }
    updates.mockResolvedValueOnce(page)

    const response = await app.inject({
      method: 'GET',
      url: '/api/anime/updates?limit=5&cursor=abc',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(page)
    expect(updates).toHaveBeenCalledWith({ limit: 5, cursor: 'abc' })
  })

  it('defaults the limit and rejects an out-of-range limit', async () => {
    updates.mockResolvedValueOnce({ items: [], nextCursor: null })

    const defaults = await app.inject({ method: 'GET', url: '/api/anime/updates' })
    expect(defaults.statusCode).toBe(200)
    expect(updates).toHaveBeenLastCalledWith({ limit: 20 })

    updates.mockClear()
    const invalid = await app.inject({ method: 'GET', url: '/api/anime/updates?limit=0' })
    expect(invalid.statusCode).toBe(400)
    expect(updates).not.toHaveBeenCalled()
  })
})
