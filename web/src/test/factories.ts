import type {
  ApiAnimeDetail,
  ApiAnimeSummary,
  ApiLibraryEntry,
  ApiPlaybackReady,
  ApiRssFeed,
} from '../api/types'
import type { Anime, Episode, LibraryEntry, ProgressEntry } from '../types'

export function makeEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    number: 1,
    title: '冒险的结束',
    titleJa: '冒険の終わり',
    airDate: '2023-09-29',
    duration: 24,
    ...overrides,
  }
}

export function makeAnime(overrides: Partial<Anime> = {}): Anime {
  return {
    id: 1,
    slug: 'frieren',
    title: '葬送的芙莉莲',
    titleJa: '葬送のフリーレン',
    titleRomaji: 'Sousou no Frieren',
    cover: '/covers/frieren.jpg',
    synopsis: '勇者一行击败魔王后的故事。',
    date: '2023-09-29',
    year: 2023,
    season: 'fall',
    status: 'airing',
    totalEpisodes: 28,
    airedEpisodes: 12,
    rating: 9.1,
    rank: 1,
    votes: 1000,
    popularity: 100,
    weekday: 5,
    studio: 'Madhouse',
    source: 'Manga',
    genres: ['奇幻', '冒险'],
    note: '',
    accent: ['#8b5cf6', '#22d3ee'],
    duration: 24,
    episodes: [makeEpisode()],
    ...overrides,
  }
}

export function makeApiAnime(overrides: Partial<ApiAnimeSummary> = {}): ApiAnimeSummary {
  return {
    id: 'anime-1',
    slug: 'frieren',
    titleCn: '葬送的芙莉莲',
    titleJa: '葬送のフリーレン',
    titleRomaji: 'Sousou no Frieren',
    coverPath: '/covers/frieren.jpg',
    bannerCoverPath: null,
    year: 2023,
    season: 'fall',
    status: 'AIRING',
    weekday: 5,
    airTime: '23:00',
    totalEpisodes: 28,
    airedEpisodes: 12,
    studio: 'Madhouse',
    source: 'Manga',
    rating: 9.1,
    rank: 1,
    votes: 1000,
    tags: [],
    genres: ['奇幻', '冒险'],
    episodeCount: 28,
    ...overrides,
  }
}

export function makeApiEpisode(
  overrides: Partial<ApiAnimeDetail['episodes'][number]> = {},
): ApiAnimeDetail['episodes'][number] {
  return {
    id: 'ep-1',
    number: 1,
    sort: 1,
    title: '冒险的结束',
    titleJa: '冒険の終わり',
    airDate: '2023-09-29T00:00:00.000Z',
    durationSec: 1440,
    mediaSource: {
      state: 'READY',
      hlsPath: '/media/frieren/1/master.m3u8',
      directPath: null,
      subtitleTracks: [],
    },
    ...overrides,
  }
}

export function makeApiDetail(overrides: Partial<ApiAnimeDetail> = {}): ApiAnimeDetail {
  return {
    ...makeApiAnime(),
    synopsis: '勇者一行击败魔王后的故事。',
    mediaReadyCount: 1,
    episodes: [makeApiEpisode()],
    ...overrides,
  }
}

export function makeLibraryEntry(overrides: Partial<ApiLibraryEntry> = {}): ApiLibraryEntry {
  return {
    animeId: 'anime-1',
    status: 'WATCHING',
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    anime: {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: 'Sousou no Frieren',
      coverPath: '/covers/frieren.jpg',
      year: 2023,
      season: 'fall',
      status: 'AIRING',
      totalEpisodes: 28,
      airedEpisodes: 12,
      rating: 9.1,
      genres: ['奇幻', '冒险'],
    },
    latestProgress: null,
    ...overrides,
  }
}

export function makeLibraryProgress(
  overrides: Partial<NonNullable<ApiLibraryEntry['latestProgress']>> = {},
): NonNullable<ApiLibraryEntry['latestProgress']> {
  return {
    episodeId: 'ep-1',
    positionSec: 120,
    durationSec: 1440,
    completed: false,
    updatedAt: '2026-01-02T00:00:00.000Z',
    episode: {
      id: 'ep-1',
      animeId: 'anime-1',
      number: 1,
      title: '冒险的结束',
      titleJa: '冒険の終わり',
      durationSec: 1440,
    },
    ...overrides,
  }
}

export function makePlaybackReady(overrides: Partial<ApiPlaybackReady> = {}): ApiPlaybackReady {
  return {
    ready: true,
    episode: {
      id: 'ep-1',
      number: 1,
      title: '冒险的结束',
      titleJa: '冒険の終わり',
      airDate: '2023-09-29T00:00:00.000Z',
      durationSec: 1440,
    },
    anime: {
      id: 'anime-1',
      slug: 'frieren',
      titleCn: '葬送的芙莉莲',
      titleJa: '葬送のフリーレン',
      titleRomaji: 'Sousou no Frieren',
      coverPath: '/covers/frieren.jpg',
      year: 2023,
      season: 'fall',
      status: 'AIRING',
      totalEpisodes: 28,
      airedEpisodes: 12,
    },
    mediaSource: {
      id: 'media-1',
      state: 'READY',
      width: 1920,
      height: 1080,
      bitrateKbps: 5000,
      posterUrl: null,
    },
    hlsUrl: 'http://media.local/hls/frieren/1/master.m3u8',
    directUrl: null,
    subtitles: [],
    trickplayUrl: null,
    durationSec: 1440,
    width: 1920,
    height: 1080,
    progress: null,
    ...overrides,
  }
}

export function makeRssFeed(overrides: Partial<ApiRssFeed> = {}): ApiRssFeed {
  return {
    id: 'feed-1',
    name: 'Mikan 本季追番',
    url: 'https://mikanani.me/RSS/MyBangumi?token=secret-token',
    kind: 'AGGREGATE',
    animeId: null,
    autoImport: true,
    episodeOffset: 0,
    active: true,
    lastSyncAt: '2026-01-02T00:00:00.000Z',
    lastError: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  }
}

export function makeLocalEntry(overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    slug: 'frieren',
    status: 'watching',
    addedAt: Date.parse('2026-01-01T00:00:00.000Z'),
    ...overrides,
  }
}

export function makeProgress(overrides: Partial<ProgressEntry> = {}): ProgressEntry {
  return {
    slug: 'frieren',
    episode: 1,
    seconds: 120,
    duration: 1440,
    updatedAt: Date.parse('2026-01-02T00:00:00.000Z'),
    ...overrides,
  }
}
