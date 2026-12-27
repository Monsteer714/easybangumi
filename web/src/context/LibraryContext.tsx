import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { AnimeStatus, LibraryEntry, LibraryStatus, ProgressEntry } from '../types'
import type { ApiLibraryEntry, ApiLibraryStatus } from '../api/types'
import { listLibrary, removeLibraryEntry, setLibraryStatus } from '../api/library'
import { getAnime as getApiAnime } from '../api/catalog'
import { ApiError } from '../api/client'
import { readStorage, writeStorage } from '../lib/storage'
import { DEMO_MODE } from '../lib/runtime'
import { useAuth } from './AuthContext'
import { useCatalog } from './CatalogContext'

// Demo seed progress lives under v1 so a production browser never rehydrates
// the old mock library. Production anonymous state uses a separate key.
const LIB_KEY = DEMO_MODE ? 'fanyu.library.v1' : 'fanyu.library.v2'
const PROGRESS_KEY = DEMO_MODE ? 'fanyu.progress.v1' : 'fanyu.progress.v2'
const now = Date.now()

const STATUS_FROM_API: Record<ApiLibraryStatus, LibraryStatus> = {
  WATCHING: 'watching',
  WISH: 'wish',
  DONE: 'done',
}

const STATUS_TO_API: Record<LibraryStatus, ApiLibraryStatus> = {
  watching: 'WATCHING',
  wish: 'WISH',
  done: 'DONE',
}

function mapServerEntry(entry: ApiLibraryEntry): LibraryEntry {
  const addedAt = Date.parse(entry.addedAt)
  return {
    slug: entry.anime.slug,
    status: STATUS_FROM_API[entry.status] ?? 'watching',
    addedAt: Number.isFinite(addedAt) ? addedAt : Date.now(),
  }
}

function mapServerProgress(entry: ApiLibraryEntry): ProgressEntry | null {
  const latest = entry.latestProgress
  if (!latest) return null
  const updatedAt = Date.parse(latest.updatedAt)
  return {
    slug: entry.anime.slug,
    episode: latest.episode.number,
    seconds: latest.completed ? latest.durationSec : latest.positionSec,
    duration: latest.durationSec,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
  }
}

export interface ProgressAnimeMeta {
  status?: AnimeStatus
  totalEpisodes?: number | null
  episodes?: ReadonlyArray<{ number: number }>
}

function finalEpisodeStatus(
  anime: ProgressAnimeMeta | undefined,
  episodeNumber: number,
): boolean | null {
  if (!anime) return null
  if (typeof anime.totalEpisodes === 'number' && anime.totalEpisodes > 0) {
    return episodeNumber >= anime.totalEpisodes
  }
  if (!anime.status) return null
  if (anime.status !== 'finished') return false
  const episodes = anime.episodes ?? []
  if (episodes.length === 0) return null
  const lastEpisode = episodes.reduce((max, item) => Math.max(max, item.number), 0)
  if (lastEpisode <= 0) return null
  return episodeNumber >= lastEpisode
}

const DEFAULT_LIBRARY: LibraryEntry[] = [
  { slug: 'kusuriya-s3', status: 'watching', addedAt: now - 86_400_000 * 32 },
  { slug: 'ao-no-hako-s2', status: 'watching', addedAt: now - 86_400_000 * 26 },
  { slug: 'edgerunners-2', status: 'watching', addedAt: now - 86_400_000 * 12 },
  { slug: 'frieren', status: 'watching', addedAt: now - 86_400_000 * 90 },
  { slug: 'shikkoku', status: 'watching', addedAt: now - 86_400_000 * 8 },
  { slug: 'natsume-s7', status: 'watching', addedAt: now - 86_400_000 * 120 },
  { slug: 'violet-evergarden', status: 'wish', addedAt: now - 86_400_000 * 5 },
  { slug: 'chainsaw-man', status: 'wish', addedAt: now - 86_400_000 * 3 },
  { slug: 'watashi-shiawase', status: 'wish', addedAt: now - 86_400_000 * 2 },
  { slug: 'bocchi-the-rock', status: 'done', addedAt: now - 86_400_000 * 60 },
  { slug: 'dungeon-meshi', status: 'done', addedAt: now - 86_400_000 * 40 },
  { slug: 'oshi-no-ko', status: 'done', addedAt: now - 86_400_000 * 21 },
  { slug: 'aot-final-s2', status: 'done', addedAt: now - 86_400_000 * 18 },
]

const DEFAULT_PROGRESS: ProgressEntry[] = [
  {
    slug: 'kusuriya-s3',
    episode: 9,
    seconds: 452,
    duration: 1440,
    updatedAt: now - 1000 * 60 * 34,
  },
  {
    slug: 'ao-no-hako-s2',
    episode: 7,
    seconds: 236,
    duration: 1440,
    updatedAt: now - 1000 * 60 * 60 * 5,
  },
  {
    slug: 'edgerunners-2',
    episode: 10,
    seconds: 522,
    duration: 1440,
    updatedAt: now - 1000 * 60 * 60 * 30,
  },
  {
    slug: 'frieren',
    episode: 5,
    seconds: 148,
    duration: 1440,
    updatedAt: now - 1000 * 60 * 60 * 52,
  },
]

const INITIAL_LIBRARY = DEMO_MODE ? DEFAULT_LIBRARY : []
const INITIAL_PROGRESS = DEMO_MODE ? DEFAULT_PROGRESS : []

interface LibraryStats {
  watching: number
  wish: number
  done: number
  episodes: number
  hours: number
}

interface LibraryContextValue {
  entries: LibraryEntry[]
  entriesSource: 'local' | 'server'
  progress: ProgressEntry[]
  stats: LibraryStats
  entryFor: (slug: string) => LibraryEntry | undefined
  isFollowed: (slug: string) => boolean
  toggleFollow: (slug: string) => boolean
  setStatus: (slug: string, status: LibraryStatus) => void
  latestProgress: (slug: string) => ProgressEntry | undefined
  progressFor: (slug: string, episode: number) => ProgressEntry | undefined
  isEpisodeWatched: (slug: string, episode: number) => boolean
  saveProgress: (
    slug: string,
    episode: number,
    seconds: number,
    duration: number,
    anime?: ProgressAnimeMeta,
  ) => void
  libraryReady: boolean
}

const LibraryContext = createContext<LibraryContextValue | null>(null)

interface LibraryState {
  authStatus: 'loading' | 'authenticated' | 'anonymous' | 'unavailable'
  entries: LibraryEntry[]
  entriesSource: 'local' | 'server'
  progress: ProgressEntry[]
  progressSource: 'local' | 'server'
  serverIds: ReadonlyMap<string, string>
  libraryReady: boolean
}

function initialLibraryState(authStatus: LibraryState['authStatus']): LibraryState {
  const localSession = authStatus === 'anonymous' || authStatus === 'unavailable'
  return {
    authStatus,
    entries: readStorage<LibraryEntry[]>(LIB_KEY, INITIAL_LIBRARY),
    entriesSource: 'local',
    progress: localSession ? readStorage<ProgressEntry[]>(PROGRESS_KEY, INITIAL_PROGRESS) : [],
    progressSource: localSession ? 'local' : 'server',
    serverIds: new Map(),
    libraryReady: authStatus !== 'loading',
  }
}

function transitionLibraryState(
  authStatus: LibraryState['authStatus'],
  previous: LibraryState,
): LibraryState {
  if (authStatus === 'authenticated') {
    return {
      ...previous,
      authStatus,
      progress: [],
      progressSource: 'server',
      libraryReady: false,
    }
  }
  if (authStatus === 'anonymous' || authStatus === 'unavailable') {
    return {
      authStatus,
      entries: readStorage<LibraryEntry[]>(LIB_KEY, INITIAL_LIBRARY),
      entriesSource: 'local',
      progress: readStorage<ProgressEntry[]>(PROGRESS_KEY, INITIAL_PROGRESS),
      progressSource: 'local',
      serverIds: new Map(),
      libraryReady: true,
    }
  }
  return { ...previous, authStatus }
}

export function LibraryProvider({ children }: { children: ReactNode }) {
  const { status: authStatus, refresh } = useAuth()
  const { apiIdFor, items } = useCatalog()
  const [storedState, setState] = useState<LibraryState>(() => initialLibraryState(authStatus))
  const libraryState =
    storedState.authStatus === authStatus
      ? storedState
      : transitionLibraryState(authStatus, storedState)
  if (libraryState !== storedState) setState(libraryState)
  const { entries, entriesSource, progress, progressSource, serverIds, libraryReady } = libraryState
  const libraryRequestId = useRef(0)
  const libraryAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const authStatusRef = useRef(authStatus)
  const followAttemptAt = useRef(new Map<string, number>())

  useEffect(() => {
    authStatusRef.current = authStatus
  }, [authStatus])

  const reloadLibrary = useCallback(async () => {
    if (!mountedRef.current || authStatusRef.current !== 'authenticated') return
    const id = ++libraryRequestId.current
    libraryAbortRef.current?.abort()
    const controller = new AbortController()
    libraryAbortRef.current = controller
    const timer = window.setTimeout(() => controller.abort(), 5_000)
    try {
      const serverEntries = await listLibrary(undefined, controller.signal)
      if (
        !mountedRef.current ||
        id !== libraryRequestId.current ||
        authStatusRef.current !== 'authenticated'
      ) {
        return
      }
      const ids = new Map<string, string>()
      for (const entry of serverEntries) ids.set(entry.anime.slug, entry.anime.id)
      const serverProgress: ProgressEntry[] = []
      for (const entry of serverEntries) {
        const item = mapServerProgress(entry)
        if (item) serverProgress.push(item)
      }
      setState((current) => ({
        ...current,
        serverIds: ids,
        entries: serverEntries.map(mapServerEntry),
        entriesSource: 'server',
        progress: serverProgress,
        progressSource: 'server',
        libraryReady: true,
      }))
    } catch (error) {
      if (!mountedRef.current || id !== libraryRequestId.current) return
      if (error instanceof ApiError && error.status === 401) {
        void refresh()
      }
      // Otherwise keep the local/demo entries available.
      setState((current) => ({ ...current, libraryReady: true }))
    } finally {
      window.clearTimeout(timer)
      if (libraryAbortRef.current === controller) libraryAbortRef.current = null
    }
  }, [refresh])

  useEffect(() => {
    if (authStatus !== 'authenticated') {
      libraryRequestId.current += 1
      libraryAbortRef.current?.abort()
      return
    }
    let active = true
    queueMicrotask(() => {
      if (active) void reloadLibrary()
    })
    return () => {
      active = false
      libraryRequestId.current += 1
      libraryAbortRef.current?.abort()
    }
  }, [authStatus, reloadLibrary])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      libraryRequestId.current += 1
      libraryAbortRef.current?.abort()
    }
  }, [])

  // The API session is the source of truth while authenticated; keep the
  // pre-login local demo cache untouched so logout can restore it. Do not
  // persist server entries during the logout transition.
  useEffect(() => {
    if (authStatus !== 'authenticated' && entriesSource === 'local') {
      writeStorage(LIB_KEY, entries)
    }
  }, [entries, authStatus, entriesSource])

  useEffect(() => {
    if (authStatus !== 'authenticated' && progressSource === 'local') {
      writeStorage(PROGRESS_KEY, progress)
    }
  }, [progress, authStatus, progressSource])

  const latestMap = useMemo(() => {
    const map = new Map<string, ProgressEntry>()
    for (const item of progress) {
      const current = map.get(item.slug)
      if (!current || current.updatedAt < item.updatedAt) map.set(item.slug, item)
    }
    return map
  }, [progress])

  const entryMap = useMemo(() => new Map(entries.map((entry) => [entry.slug, entry])), [entries])
  const animeBySlug = useMemo(() => new Map(items.map((anime) => [anime.slug, anime])), [items])

  const stats = useMemo<LibraryStats>(() => {
    let episodes = 0
    let minutes = 0
    for (const [slug, item] of latestMap) {
      const anime = animeBySlug.get(slug)
      if (!anime) continue
      const watched = Math.min(item.episode, anime.totalEpisodes)
      episodes += watched
      minutes += watched * anime.duration
    }
    return {
      watching: entries.filter((entry) => entry.status === 'watching').length,
      wish: entries.filter((entry) => entry.status === 'wish').length,
      done: entries.filter((entry) => entry.status === 'done').length,
      episodes,
      hours: Math.round(minutes / 6) / 10,
    }
  }, [entries, latestMap, animeBySlug])

  const entryFor = useCallback((slug: string) => entryMap.get(slug), [entryMap])

  const isFollowed = useCallback((slug: string) => entryMap.has(slug), [entryMap])

  const resolveAnimeId = useCallback(
    (slug: string) => serverIds.get(slug) ?? apiIdFor(slug),
    [serverIds, apiIdFor],
  )

  const syncFollow = useCallback(
    async (slug: string, follow: boolean) => {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 8_000)
      try {
        let animeId = resolveAnimeId(slug)
        if (!animeId) animeId = (await getApiAnime(slug, controller.signal)).id
        await (follow
          ? setLibraryStatus(animeId, 'WATCHING', controller.signal)
          : removeLibraryEntry(animeId, controller.signal))
      } finally {
        window.clearTimeout(timer)
      }
    },
    [resolveAnimeId],
  )

  const syncStatus = useCallback(
    async (slug: string, status: ApiLibraryStatus) => {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 8_000)
      try {
        let animeId = resolveAnimeId(slug)
        if (!animeId) animeId = (await getApiAnime(slug, controller.signal)).id
        await setLibraryStatus(animeId, status, controller.signal)
      } finally {
        window.clearTimeout(timer)
      }
    },
    [resolveAnimeId],
  )

  const syncFailure = useCallback(
    (error: unknown) => {
      if (!mountedRef.current) return
      if (error instanceof ApiError && error.status === 401) {
        void refresh()
        return
      }
      if (authStatusRef.current === 'authenticated') void reloadLibrary()
    },
    [refresh, reloadLibrary],
  )

  const toggleFollow = useCallback(
    (slug: string) => {
      const exists = entryMap.has(slug)
      const followed = !exists
      setState((current) => {
        const currentExists = current.entries.some((entry) => entry.slug === slug)
        const entries = currentExists
          ? current.entries.filter((entry) => entry.slug !== slug)
          : [{ slug, status: 'watching' as const, addedAt: Date.now() }, ...current.entries]
        return { ...current, entries }
      })

      if (authStatus === 'authenticated') {
        void syncFollow(slug, !exists).catch(syncFailure)
      }
      return followed
    },
    [entryMap, authStatus, syncFollow, syncFailure],
  )

  const setStatus = useCallback(
    (slug: string, status: LibraryStatus) => {
      setState((current) => {
        const exists = current.entries.some((entry) => entry.slug === slug)
        const entries = !exists
          ? [{ slug, status, addedAt: Date.now() }, ...current.entries]
          : current.entries.map((entry) => (entry.slug === slug ? { ...entry, status } : entry))
        return { ...current, entries }
      })

      if (authStatus === 'authenticated') {
        void syncStatus(slug, STATUS_TO_API[status]).catch(syncFailure)
      }
    },
    [authStatus, syncStatus, syncFailure],
  )

  const latestProgress = useCallback((slug: string) => latestMap.get(slug), [latestMap])

  const progressFor = useCallback(
    (slug: string, episode: number) =>
      progress.find((item) => item.slug === slug && item.episode === episode),
    [progress],
  )

  const isEpisodeWatched = useCallback(
    (slug: string, episode: number) => {
      const item = progress.find((entry) => entry.slug === slug && entry.episode === episode)
      if (item && item.duration > 0 && item.seconds / item.duration >= 0.95) return true
      const latest = latestMap.get(slug)
      return Boolean(latest && latest.episode > episode)
    },
    [progress, latestMap],
  )

  const saveProgress = useCallback(
    (
      slug: string,
      episode: number,
      seconds: number,
      duration: number,
      anime?: ProgressAnimeMeta,
    ) => {
      if (!Number.isFinite(seconds) || seconds < 3) return
      const stamp = Date.now()
      const existing = entryMap.get(slug)
      const safeDuration =
        Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.round(duration)) : 0
      const safeSeconds = safeDuration
        ? Math.min(safeDuration, Math.max(0, Math.round(seconds)))
        : 0
      const completed = safeDuration > 0 && safeSeconds / safeDuration >= 0.95
      const finalEpisode = finalEpisodeStatus(anime ?? animeBySlug.get(slug), episode)
      const autoDone = completed && finalEpisode === true
      setState((current) => {
        const index = current.progress.findIndex(
          (item) => item.slug === slug && item.episode === episode,
        )
        const nextItem: ProgressEntry = { slug, episode, seconds, duration, updatedAt: stamp }
        const progress =
          index === -1
            ? [nextItem, ...current.progress]
            : current.progress.map((item, i) =>
                i === index ? { ...nextItem, updatedAt: stamp } : item,
              )
        const currentEntry = current.entries.find((entry) => entry.slug === slug)
        let entries = current.entries
        if (autoDone) {
          if (!currentEntry) {
            entries = [{ slug, status: 'done', addedAt: stamp }, ...current.entries]
          } else if (currentEntry.status !== 'done') {
            entries = current.entries.map((entry) =>
              entry.slug === slug ? { ...entry, status: 'done' } : entry,
            )
          }
        } else if (!currentEntry) {
          entries = [{ slug, status: 'watching', addedAt: stamp }, ...current.entries]
        } else if (currentEntry.status === 'wish') {
          entries = current.entries.map((entry) =>
            entry.slug === slug ? { ...entry, status: 'watching' } : entry,
          )
        }
        return { ...current, progress, entries }
      })

      // Watching an unfollowed/wish title follows it server-side too. Progress
      // stays in memory while authenticated (the server is the source) and is
      // never written to the local cache. A failed follow is retried at most
      // once a minute, not every progress tick. Final-episode completion lets
      // the server's progress write mark DONE without racing a WATCHING sync;
      // if completed metadata cannot decide whether this is the final episode,
      // skip the WATCHING sync too rather than risk overwriting server DONE.
      if (
        authStatus === 'authenticated' &&
        !autoDone &&
        !(completed && finalEpisode === null) &&
        (!existing || existing.status === 'wish')
      ) {
        const lastAttempt = followAttemptAt.current.get(slug) ?? 0
        if (stamp - lastAttempt >= 60_000) {
          followAttemptAt.current.set(slug, stamp)
          void syncStatus(slug, 'WATCHING').catch(syncFailure)
        }
      }
    },
    [animeBySlug, authStatus, entryMap, syncStatus, syncFailure],
  )

  const value = useMemo<LibraryContextValue>(
    () => ({
      entries,
      entriesSource,
      progress,
      stats,
      entryFor,
      isFollowed,
      toggleFollow,
      setStatus,
      latestProgress,
      progressFor,
      isEpisodeWatched,
      saveProgress,
      libraryReady,
    }),
    [
      entries,
      entriesSource,
      progress,
      stats,
      entryFor,
      isFollowed,
      toggleFollow,
      setStatus,
      latestProgress,
      progressFor,
      isEpisodeWatched,
      saveProgress,
      libraryReady,
    ],
  )

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>
}

export function useLibrary(): LibraryContextValue {
  const context = useContext(LibraryContext)
  if (!context) throw new Error('useLibrary must be used inside LibraryProvider')
  return context
}
