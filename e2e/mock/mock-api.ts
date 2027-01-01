import type { Page } from '@playwright/test'

export interface MockUser {
  id: string
  username: string
  name: string
  role: 'ADMIN' | 'MEMBER'
}

export const ADMIN_USER: MockUser = {
  id: 'user-admin',
  username: 'admin',
  name: 'Admin',
  role: 'ADMIN',
}

export const GUEST_USER: MockUser = {
  id: 'user-guest',
  username: 'guest',
  name: 'Guest',
  role: 'MEMBER',
}

const CREATED_AT = '2026-01-01T00:00:00.000Z'
const UPDATED_AT = '2026-01-02T00:00:00.000Z'

const FRIEREN = {
  id: 'anime-frieren',
  slug: 'frieren',
  titleCn: '葬送的芙莉莲',
  titleJa: '葬送のフリーレン',
  titleRomaji: 'Sousou no Frieren',
  coverPath: null,
  bannerCoverPath: null,
  year: 2023,
  season: 'fall',
  status: 'AIRING',
  weekday: 5,
  airTime: null,
  totalEpisodes: 12,
  airedEpisodes: 2,
  studio: 'Madhouse',
  source: 'Manga',
  rating: 9.1,
  rank: 1,
  votes: 1000,
  tags: [],
  genres: ['奇幻', '冒险'],
  episodeCount: 2,
}

const BOCCHI = {
  id: 'anime-bocchi',
  slug: 'bocchi',
  titleCn: '孤独摇滚！',
  titleJa: 'ぼっち・ざ・ろっく！',
  titleRomaji: 'Bocchi the Rock!',
  coverPath: null,
  bannerCoverPath: null,
  year: 2022,
  season: 'fall',
  status: 'FINISHED',
  weekday: null,
  airTime: null,
  totalEpisodes: 12,
  airedEpisodes: 12,
  studio: 'CloverWorks',
  source: 'Manga',
  rating: 8.9,
  rank: 2,
  votes: 900,
  tags: [],
  genres: ['音乐', '日常'],
  episodeCount: 12,
}

const FRIEREN_DETAIL = {
  ...FRIEREN,
  synopsis: '勇者一行击败魔王后的故事。',
  mediaReadyCount: 2,
  episodes: [
    {
      id: 'ep-frieren-1',
      number: 1,
      sort: 1,
      title: '冒险的结束',
      titleJa: '冒険の終わり',
      airDate: '2023-09-29T00:00:00.000Z',
      durationSec: 1440,
      mediaSource: {
        state: 'READY',
        hlsPath: '/media/hls/anime-frieren/ep-frieren-1/master.m3u8',
        directPath: null,
        subtitleTracks: [],
      },
    },
    {
      id: 'ep-frieren-2',
      number: 2,
      sort: 2,
      title: '第二话',
      titleJa: '第二話',
      airDate: '2023-10-06T00:00:00.000Z',
      durationSec: 1440,
      mediaSource: {
        state: 'READY',
        hlsPath: '/media/hls/anime-frieren/ep-frieren-2/master.m3u8',
        directPath: null,
        subtitleTracks: [],
      },
    },
  ],
}

const BOCCHI_DETAIL = {
  ...BOCCHI,
  synopsis: '社恐少女组建乐队的日常。',
  mediaReadyCount: 0,
  episodes: [
    {
      id: 'ep-bocchi-1',
      number: 1,
      sort: 1,
      title: '转瞬即逝的东京',
      titleJa: '瞬きもせず',
      airDate: '2022-10-09T00:00:00.000Z',
      durationSec: 1440,
      mediaSource: null,
    },
  ],
}

const LIBRARY_ENTRIES = [
  {
    animeId: FRIEREN.id,
    status: 'WATCHING',
    addedAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    anime: {
      id: FRIEREN.id,
      slug: FRIEREN.slug,
      titleCn: FRIEREN.titleCn,
      titleJa: FRIEREN.titleJa,
      titleRomaji: FRIEREN.titleRomaji,
      coverPath: null,
      year: FRIEREN.year,
      season: FRIEREN.season,
      status: FRIEREN.status,
      totalEpisodes: FRIEREN.totalEpisodes,
      airedEpisodes: FRIEREN.airedEpisodes,
      rating: FRIEREN.rating,
      genres: FRIEREN.genres,
    },
    latestProgress: {
      episodeId: 'ep-frieren-1',
      positionSec: 120,
      durationSec: 1440,
      completed: false,
      updatedAt: UPDATED_AT,
      episode: {
        id: 'ep-frieren-1',
        animeId: FRIEREN.id,
        number: 1,
        title: '冒险的结束',
        titleJa: '冒険の終わり',
        durationSec: 1440,
      },
    },
  },
  {
    animeId: BOCCHI.id,
    status: 'WISH',
    addedAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    anime: {
      id: BOCCHI.id,
      slug: BOCCHI.slug,
      titleCn: BOCCHI.titleCn,
      titleJa: BOCCHI.titleJa,
      titleRomaji: BOCCHI.titleRomaji,
      coverPath: null,
      year: BOCCHI.year,
      season: BOCCHI.season,
      status: BOCCHI.status,
      totalEpisodes: BOCCHI.totalEpisodes,
      airedEpisodes: BOCCHI.airedEpisodes,
      rating: BOCCHI.rating,
      genres: BOCCHI.genres,
    },
    latestProgress: null,
  },
]

const TASK_SUMMARY = {
  total: 0,
  downloading: 0,
  queued: 0,
  stalled: 0,
  paused: 0,
  seeding: 0,
  checking: 0,
  error: 0,
  unknown: 0,
  stale: false,
}

const TASK_STATES = {
  QUEUED: 0,
  SCRAPING: 0,
  DOWNLOADING: 0,
  IDENTIFYING: 0,
  TRANSCODING: 0,
  SEEDING: 0,
  READY: 0,
  FAILED: 0,
  NEEDS_REVIEW: 1,
}

const REVIEW_ITEM_TITLE = '[E2E] Mock Review Release - 03 [1080p]'

function roomSnapshot() {
  const host = { id: ADMIN_USER.id, username: ADMIN_USER.username, name: ADMIN_USER.name }
  const guest = { id: GUEST_USER.id, username: GUEST_USER.username, name: GUEST_USER.name }
  const episodeAnime = {
    id: FRIEREN.id,
    slug: FRIEREN.slug,
    titleCn: FRIEREN.titleCn,
    titleJa: FRIEREN.titleJa,
    coverPath: null,
    year: FRIEREN.year,
    totalEpisodes: FRIEREN.totalEpisodes,
  }
  const episode = {
    id: 'ep-frieren-1',
    number: 1,
    title: '冒险的结束',
    titleJa: '冒険の終わり',
    durationSec: 1440,
    anime: episodeAnime,
  }
  const room = {
    id: 'room-1',
    code: 'EBG-E2E1',
    name: 'E2E 放映室',
    hostId: ADMIN_USER.id,
    episodeId: episode.id,
    status: 'OPEN',
    currentTime: 60,
    playing: false,
    version: 1,
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    host,
    episode,
    memberCount: 2,
  }
  return {
    state: {
      roomId: room.id,
      episodeId: episode.id,
      hostId: room.hostId,
      currentTime: room.currentTime,
      playing: room.playing,
      version: room.version,
      updatedAt: Date.now(),
      status: 'paused',
    },
    serverNow: Date.now(),
    members: [
      {
        userId: ADMIN_USER.id,
        role: 'HOST',
        joinedAt: CREATED_AT,
        lastSeenAt: UPDATED_AT,
        user: host,
      },
      {
        userId: GUEST_USER.id,
        role: 'GUEST',
        joinedAt: CREATED_AT,
        lastSeenAt: UPDATED_AT,
        user: guest,
      },
    ],
    room,
  }
}

function reviewDetail(item: Record<string, unknown>) {
  return {
    id: String(item.id),
    feedId: String(item.feedId),
    guid: 'e2e-review-guid',
    enclosureUrl: 'magnet:?xt=urn:btih:review-fixture',
    title: String(item.title),
    pubDate: CREATED_AT,
    parsedTitle: String(item.parsedTitle),
    season: null,
    episode: Number(item.episode),
    group: null,
    resolution: '1080p',
    subtitle: null,
    animeId: String(item.animeId ?? 'anime-frieren'),
    episodeId: 'ep-frieren-1',
    taskId: 'task-review-1',
    state: 'TASK_CREATED',
    matchConfidence: 1,
    error: null,
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
  }
}

function bindTask() {
  return {
    id: 'task-review-1',
    infohash: null,
    title: REVIEW_ITEM_TITLE,
    magnet: null,
    sourceUrl: null,
    animeId: FRIEREN.id,
    episodeId: 'ep-frieren-1',
    state: 'QUEUED',
    progress: 0,
    speedBps: null,
    etaSec: null,
    savePath: null,
    error: null,
    fileName: null,
    matchConfidence: 1,
    matchedEpisode: 3,
    needsReview: false,
    matchSource: 'MANUAL',
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
  }
}

export interface MockApiOptions {
  user?: MockUser | null
}

export async function installMockApi(page: Page, options: MockApiOptions = {}): Promise<void> {
  let currentUser = options.user ?? null
  let reviewItems: Array<Record<string, unknown>> = [
    {
      id: 'review-1',
      feedId: 'feed-1',
      feedName: 'E2E Feed',
      title: REVIEW_ITEM_TITLE,
      parsedTitle: 'Mock Review Release',
      season: null,
      episode: 3,
      state: 'NEEDS_REVIEW',
      error: 'Could not match to an anime',
      matchConfidence: null,
      animeId: null,
      animeTitle: null,
      animeSlug: null,
      taskId: null,
      taskState: null,
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    },
  ]

  await page.route('**/socket.io/**', (route) => route.abort())

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url(), 'http://127.0.0.1')
    const path = url.pathname
    const method = request.method()

    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

    if (path === '/api/auth/config' && method === 'GET') {
      return json(200, {
        mode: 'local',
        registrationEnabled: false,
        inviteCreationEnabled: false,
        passwordChangeEnabled: false,
      })
    }
    if (path === '/api/auth/login' && method === 'POST') {
      const raw = request.postData()
      let body: Record<string, unknown> = {}
      try {
        const parsed: unknown = raw ? JSON.parse(raw) : {}
        if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
      } catch {
        body = {}
      }
      if (body.username === 'admin' && body.password === 'admin') {
        currentUser = ADMIN_USER
        return json(200, currentUser)
      }
      return json(401, { statusCode: 401, error: 'Unauthorized', message: 'Invalid credentials' })
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      currentUser = null
      return json(200, { ok: true })
    }
    if (path === '/api/auth/me' && method === 'GET') {
      if (!currentUser) {
        return json(401, {
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        })
      }
      return json(200, currentUser)
    }
    if (path === '/api/anime' && method === 'GET') {
      return json(200, { items: [FRIEREN, BOCCHI], total: 2, page: 1, pageSize: 48 })
    }
    if (path === '/api/anime/genres' && method === 'GET') {
      return json(200, ['奇幻', '冒险', '音乐', '日常'])
    }
    if (path === '/api/anime/calendar' && method === 'GET') {
      return json(200, [])
    }
    if (path === '/api/anime/frieren' && method === 'GET') return json(200, FRIEREN_DETAIL)
    if (path === '/api/anime/bocchi' && method === 'GET') return json(200, BOCCHI_DETAIL)
    if (path.endsWith('/episodes') && path.startsWith('/api/anime/') && method === 'GET') {
      const slug = path.split('/')[3]
      const detail = slug === 'bocchi' ? BOCCHI_DETAIL : FRIEREN_DETAIL
      return json(200, detail.episodes)
    }
    if (path === '/api/library' && method === 'GET') {
      if (!currentUser) {
        return json(401, {
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        })
      }
      return json(200, LIBRARY_ENTRIES)
    }
    if (path.startsWith('/api/playback/') && method === 'GET') {
      if (!currentUser) {
        return json(401, {
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        })
      }
      return json(200, { ready: false, reason: 'processing' })
    }
    if (path === '/api/rooms/room-1/join' && method === 'POST') {
      if (!currentUser) {
        return json(401, {
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        })
      }
      return json(200, roomSnapshot())
    }
    if (path === '/api/rooms/room-1/messages' && method === 'GET') return json(200, [])
    if (path === '/api/rooms' && method === 'GET') return json(200, [])
    if (path === '/api/admin/tasks' && method === 'GET') {
      return json(200, {
        items: [],
        total: 0,
        page: 1,
        pageSize: 100,
        totalPages: 0,
        downloads: TASK_SUMMARY,
      })
    }
    if (path === '/api/admin/feeds' && method === 'GET') return json(200, [])
    if (path === '/api/admin/stats' && method === 'GET') {
      return json(200, {
        total: 1,
        byState: TASK_STATES,
        feeds: { total: 0, active: 0 },
      })
    }
    if (path === '/api/admin/rss/items' && method === 'GET') {
      return json(200, {
        items: reviewItems,
        total: reviewItems.length,
        page: 1,
        pageSize: 20,
        totalPages: reviewItems.length > 0 ? 1 : 0,
      })
    }
    const bindMatch = /^\/api\/admin\/rss\/items\/([^/]+)\/bind$/.exec(path)
    if (bindMatch && method === 'POST') {
      const itemId = decodeURIComponent(bindMatch[1])
      const item = reviewItems.find((candidate) => candidate.id === itemId)
      if (!item) {
        return json(404, { statusCode: 404, error: 'Not Found', message: 'RSS item not found' })
      }
      reviewItems = reviewItems.filter((candidate) => candidate.id !== itemId)
      return json(200, { item: reviewDetail(item), task: bindTask() })
    }
    if (path === '/api/admin/system/status' && method === 'GET') {
      return json(200, null)
    }
    if (path.startsWith('/api/progress/') && method === 'PUT') {
      return json(200, {
        episodeId: 'ep-frieren-1',
        positionSec: 0,
        durationSec: 1,
        completed: false,
        updatedAt: UPDATED_AT,
      })
    }

    return json(404, { statusCode: 404, error: 'Not Found', message: `Unmocked ${method} ${path}` })
  })
}

export const FIXTURE_ANIME_TITLE = FRIEREN.titleCn
export const FIXTURE_WISH_TITLE = BOCCHI.titleCn
export const FIXTURE_REVIEW_TITLE = REVIEW_ITEM_TITLE
