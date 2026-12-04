import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { LibraryEntry, LibraryStatus, ProgressEntry } from '../types'
import { animeMap } from '../data/anime'
import { readStorage, writeStorage } from '../lib/storage'

const LIB_KEY = 'fanyu.library.v1'
const PROGRESS_KEY = 'fanyu.progress.v1'
const now = Date.now()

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

interface LibraryStats {
  watching: number
  wish: number
  done: number
  episodes: number
  hours: number
}

interface LibraryContextValue {
  entries: LibraryEntry[]
  progress: ProgressEntry[]
  stats: LibraryStats
  entryFor: (slug: string) => LibraryEntry | undefined
  isFollowed: (slug: string) => boolean
  toggleFollow: (slug: string) => boolean
  setStatus: (slug: string, status: LibraryStatus) => void
  latestProgress: (slug: string) => ProgressEntry | undefined
  progressFor: (slug: string, episode: number) => ProgressEntry | undefined
  isEpisodeWatched: (slug: string, episode: number) => boolean
  saveProgress: (slug: string, episode: number, seconds: number, duration: number) => void
}

const LibraryContext = createContext<LibraryContextValue | null>(null)

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<LibraryEntry[]>(() =>
    readStorage<LibraryEntry[]>(LIB_KEY, DEFAULT_LIBRARY),
  )
  const [progress, setProgress] = useState<ProgressEntry[]>(() =>
    readStorage<ProgressEntry[]>(PROGRESS_KEY, DEFAULT_PROGRESS),
  )

  useEffect(() => writeStorage(LIB_KEY, entries), [entries])
  useEffect(() => writeStorage(PROGRESS_KEY, progress), [progress])

  const latestMap = useMemo(() => {
    const map = new Map<string, ProgressEntry>()
    for (const item of progress) {
      const current = map.get(item.slug)
      if (!current || current.updatedAt < item.updatedAt) map.set(item.slug, item)
    }
    return map
  }, [progress])

  const entryMap = useMemo(() => new Map(entries.map((entry) => [entry.slug, entry])), [entries])

  const stats = useMemo<LibraryStats>(() => {
    let episodes = 0
    let minutes = 0
    for (const [slug, item] of latestMap) {
      const anime = animeMap.get(slug)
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
  }, [entries, latestMap])

  const entryFor = useCallback((slug: string) => entryMap.get(slug), [entryMap])

  const isFollowed = useCallback((slug: string) => entryMap.has(slug), [entryMap])

  const toggleFollow = useCallback(
    (slug: string) => {
      let followed = false
      setEntries((prev) => {
        const exists = prev.some((entry) => entry.slug === slug)
        if (exists) {
          followed = false
          return prev.filter((entry) => entry.slug !== slug)
        }
        followed = true
        return [{ slug, status: 'watching', addedAt: Date.now() }, ...prev]
      })
      return followed
    },
    [],
  )

  const setStatus = useCallback((slug: string, status: LibraryStatus) => {
    setEntries((prev) => {
      const exists = prev.some((entry) => entry.slug === slug)
      if (!exists) return [{ slug, status, addedAt: Date.now() }, ...prev]
      return prev.map((entry) => (entry.slug === slug ? { ...entry, status } : entry))
    })
  }, [])

  const latestProgress = useCallback((slug: string) => latestMap.get(slug), [latestMap])

  const progressFor = useCallback(
    (slug: string, episode: number) =>
      progress.find((item) => item.slug === slug && item.episode === episode),
    [progress],
  )

  const isEpisodeWatched = useCallback(
    (slug: string, episode: number) => {
      const item = progress.find((entry) => entry.slug === slug && entry.episode === episode)
      if (item && item.duration > 0 && item.seconds / item.duration >= 0.92) return true
      const latest = latestMap.get(slug)
      return Boolean(latest && latest.episode > episode)
    },
    [progress, latestMap],
  )

  const saveProgress = useCallback(
    (slug: string, episode: number, seconds: number, duration: number) => {
      if (!Number.isFinite(seconds) || seconds < 3) return
      const stamp = Date.now()
      setProgress((prev) => {
        const index = prev.findIndex((item) => item.slug === slug && item.episode === episode)
        const nextItem: ProgressEntry = { slug, episode, seconds, duration, updatedAt: stamp }
        if (index === -1) return [nextItem, ...prev]
        return prev.map((item, i) => (i === index ? { ...nextItem, updatedAt: stamp } : item))
      })
      setEntries((prev) => {
        const exists = prev.find((entry) => entry.slug === slug)
        if (!exists) return [{ slug, status: 'watching', addedAt: stamp }, ...prev]
        if (exists.status === 'wish') {
          return prev.map((entry) =>
            entry.slug === slug ? { ...entry, status: 'watching' } : entry,
          )
        }
        return prev
      })
    },
    [],
  )

  const value = useMemo<LibraryContextValue>(
    () => ({
      entries,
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
    }),
    [
      entries,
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
    ],
  )

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>
}

export function useLibrary(): LibraryContextValue {
  const context = useContext(LibraryContext)
  if (!context) throw new Error('useLibrary must be used inside LibraryProvider')
  return context
}
