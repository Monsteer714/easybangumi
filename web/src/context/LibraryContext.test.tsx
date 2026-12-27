import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { ApiError } from '../api/client'
import type { AuthStatus } from '../context/AuthContext'
import { LibraryProvider, useLibrary } from './LibraryContext'
import {
  makeAnime,
  makeApiDetail,
  makeEpisode,
  makeLibraryEntry,
  makeLibraryProgress,
  makeLocalEntry,
  makeProgress,
} from '../test/factories'
import { deferred } from '../test/deferred'

const auth = vi.hoisted(() => ({
  status: 'anonymous' as AuthStatus,
  refresh: vi.fn(),
}))

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
  apiIdFor: vi.fn<(slug: string) => string | undefined>(),
}))

const api = vi.hoisted(() => ({
  listLibrary: vi.fn(),
  setLibraryStatus: vi.fn(),
  removeLibraryEntry: vi.fn(),
}))

const catalogApi = vi.hoisted(() => ({
  getAnime: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    status: auth.status,
    refresh: auth.refresh,
    user: auth.status === 'authenticated' ? { id: 'u1' } : null,
  }),
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => catalog,
}))

vi.mock('../api/library', () => api)
vi.mock('../api/catalog', () => catalogApi)

const LIB_KEY = 'fanyu.library.v2'
const PROGRESS_KEY = 'fanyu.progress.v2'

function wrapper({ children }: { children: ReactNode }) {
  return <LibraryProvider>{children}</LibraryProvider>
}

beforeEach(() => {
  window.localStorage.clear()
  auth.status = 'anonymous'
  auth.refresh.mockReset()
  catalog.items = [makeAnime()]
  catalog.apiIdFor.mockReset()
  catalog.apiIdFor.mockReturnValue(undefined)
  api.listLibrary.mockReset()
  api.setLibraryStatus.mockReset().mockResolvedValue({})
  api.removeLibraryEntry.mockReset().mockResolvedValue({ deleted: true })
  catalogApi.getAnime.mockReset()
})

describe('LibraryContext', () => {
  it('hydrates anonymous state from local storage and computes stats', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry()]))
    window.localStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify([makeProgress({ episode: 5, seconds: 600, duration: 1440 })]),
    )

    const { result } = renderHook(() => useLibrary(), { wrapper })

    expect(result.current.entriesSource).toBe('local')
    expect(result.current.entries).toEqual([makeLocalEntry()])
    expect(result.current.progress).toHaveLength(1)
    expect(result.current.stats).toEqual({
      watching: 1,
      wish: 0,
      done: 0,
      episodes: 5,
      hours: 2,
    })
    expect(api.listLibrary).not.toHaveBeenCalled()
    expect(result.current.libraryReady).toBe(true)
  })

  it('maps server entries and completed progress', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([
      makeLibraryEntry({
        status: 'WISH',
        addedAt: '2026-02-01T00:00:00.000Z',
        latestProgress: makeLibraryProgress({
          completed: true,
          positionSec: 100,
          durationSec: 1440,
        }),
      }),
    ])

    const { result } = renderHook(() => useLibrary(), { wrapper })

    await waitFor(() => expect(result.current.entriesSource).toBe('server'))
    expect(result.current.libraryReady).toBe(true)

    expect(result.current.entries).toEqual([
      {
        slug: 'frieren',
        status: 'wish',
        addedAt: Date.parse('2026-02-01T00:00:00.000Z'),
      },
    ])
    expect(result.current.progress).toEqual([
      {
        slug: 'frieren',
        episode: 1,
        seconds: 1440,
        duration: 1440,
        updatedAt: Date.parse('2026-01-02T00:00:00.000Z'),
      },
    ])
  })

  it('waits for auth and server library before becoming ready', async () => {
    auth.status = 'loading'
    const pending = deferred<ReturnType<typeof makeLibraryEntry>[]>()
    api.listLibrary.mockReturnValue(pending.promise)
    const { result, rerender } = renderHook(() => useLibrary(), { wrapper })
    expect(result.current.libraryReady).toBe(false)

    auth.status = 'authenticated'
    rerender()
    expect(result.current.libraryReady).toBe(false)

    pending.resolve([])
    await waitFor(() => expect(result.current.libraryReady).toBe(true))
  })

  it('becomes ready with local state when the library request fails', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockRejectedValue(new Error('offline'))

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.libraryReady).toBe(true))
    expect(result.current.entriesSource).toBe('local')
  })

  it('follows locally without calling the API when anonymous', () => {
    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.toggleFollow('frieren')
    })

    expect(result.current.entries).toEqual([
      { slug: 'frieren', status: 'watching', addedAt: expect.any(Number) },
    ])
    expect(JSON.parse(window.localStorage.getItem(LIB_KEY) ?? '[]')).toEqual(result.current.entries)
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('optimistically follows on the server using the known anime id', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry()])
    catalog.apiIdFor.mockReturnValue('anime-1')

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.toggleFollow('solo-leveling')
    })

    expect(result.current.entryFor('solo-leveling')?.status).toBe('watching')
    expect(api.setLibraryStatus).toHaveBeenCalledWith('anime-1', 'WATCHING', expect.anything())
  })

  it('resolves an unknown anime id through the catalog API', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([])
    catalogApi.getAnime.mockResolvedValue(makeApiDetail({ id: 'anime-9' }))

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.toggleFollow('new-show')
    })

    await waitFor(() =>
      expect(api.setLibraryStatus).toHaveBeenCalledWith('anime-9', 'WATCHING', expect.anything()),
    )
  })

  it('reloads server truth when a follow request fails', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry()])
    api.setLibraryStatus.mockRejectedValue(new Error('offline'))

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.toggleFollow('solo-leveling')
    })

    expect(result.current.entryFor('solo-leveling')).toBeDefined()
    await waitFor(() => expect(api.listLibrary).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.entryFor('solo-leveling')).toBeUndefined())
  })

  it('refreshes the session when the library request returns 401', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockRejectedValue(new ApiError(401, 'unauthorized', null))

    renderHook(() => useLibrary(), { wrapper })

    await waitFor(() => expect(auth.refresh).toHaveBeenCalledTimes(1))
  })

  it('maps setStatus to the API enum and updates the entry', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry()])

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.setStatus('frieren', 'done')
    })

    expect(result.current.entryFor('frieren')?.status).toBe('done')
    expect(api.setLibraryStatus).toHaveBeenCalledWith('anime-1', 'DONE', expect.anything())
  })

  it('ignores progress below three seconds', () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([])

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 1, 2, 1440)
    })

    expect(result.current.progress).toEqual([])
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('saves progress and promotes a wish entry to watching', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry({ status: 'WISH' })])

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.saveProgress('frieren', 2, 120, 1440)
    })

    expect(result.current.progress).toEqual([
      {
        slug: 'frieren',
        episode: 2,
        seconds: 120,
        duration: 1440,
        updatedAt: expect.any(Number),
      },
    ])
    expect(result.current.entryFor('frieren')?.status).toBe('watching')
    await waitFor(() =>
      expect(api.setLibraryStatus).toHaveBeenCalledWith('anime-1', 'WATCHING', expect.anything()),
    )
  })

  it('auto-moves a local entry to done when the final episode reaches 95%', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry({ status: 'wish' })]))
    catalog.items = [
      makeAnime({
        status: 'finished',
        totalEpisodes: 12,
        episodes: [makeEpisode({ number: 12 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 12, 1368, 1440)
    })

    expect(result.current.entryFor('frieren')?.status).toBe('done')
    expect(JSON.parse(window.localStorage.getItem(LIB_KEY) ?? '[]')[0].status).toBe('done')
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('does not auto-complete an airing anime with unknown total at its latest episode', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry()]))
    catalog.items = [
      makeAnime({
        status: 'airing',
        totalEpisodes: 0,
        episodes: Array.from({ length: 12 }, (_, index) => makeEpisode({ number: index + 1 })),
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440)
    })

    expect(result.current.entryFor('frieren')?.status).toBe('watching')
  })

  it('auto-completes an airing anime when a known total is reached', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry({ status: 'wish' })]))
    catalog.items = [
      makeAnime({
        status: 'airing',
        totalEpisodes: 12,
        episodes: [makeEpisode({ number: 12 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440)
    })

    expect(result.current.entryFor('frieren')?.status).toBe('done')
  })

  it('uses the highest catalog episode for a finished anime with unknown total', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry()]))
    catalog.items = [
      makeAnime({
        status: 'finished',
        totalEpisodes: 0,
        episodes: [makeEpisode({ number: 1 }), makeEpisode({ number: 12 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 11, 1440, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('watching')

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('done')
  })

  it('creates a done entry when a single-episode title finishes', () => {
    catalog.items = [
      makeAnime({
        status: 'finished',
        totalEpisodes: 1,
        episodes: [makeEpisode({ number: 1 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 1, 1440, 1440)
    })

    expect(result.current.entryFor('frieren')).toMatchObject({
      slug: 'frieren',
      status: 'done',
    })
  })

  it('keeps a manual override until the final episode completes again', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry({ status: 'done' })]))
    catalog.items = [
      makeAnime({
        status: 'finished',
        totalEpisodes: 12,
        episodes: [makeEpisode({ number: 12 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 1, 1440, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('done')

    act(() => {
      result.current.setStatus('frieren', 'watching')
    })
    expect(result.current.entryFor('frieren')?.status).toBe('watching')

    act(() => {
      result.current.saveProgress('frieren', 12, 300, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('watching')

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('done')
  })

  it('optimistically marks server-backed entries done without a WATCHING sync', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry({ status: 'WISH' })])
    catalog.apiIdFor.mockReturnValue('anime-1')
    catalog.items = [
      makeAnime({
        status: 'finished',
        totalEpisodes: 12,
        episodes: [makeEpisode({ number: 12 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('done')

    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('uses caller anime metadata when the catalog page does not include the title', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry({ status: 'WISH' })])
    catalog.apiIdFor.mockReturnValue('anime-1')
    catalog.items = []

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440, {
        status: 'finished',
        totalEpisodes: 12,
        episodes: [makeEpisode({ number: 12 })],
      })
    })
    expect(result.current.entryFor('frieren')?.status).toBe('done')

    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('skips a racing WATCHING sync when completed metadata is unavailable', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry({ status: 'WISH' })])
    catalog.apiIdFor.mockReturnValue('anime-1')
    catalog.items = []

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440)
    })

    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('treats incomplete metadata as unknown for completed progress', async () => {
    auth.status = 'authenticated'
    api.listLibrary.mockResolvedValue([makeLibraryEntry({ status: 'WISH' })])
    catalog.apiIdFor.mockReturnValue('anime-1')
    catalog.items = []

    const { result } = renderHook(() => useLibrary(), { wrapper })
    await waitFor(() => expect(result.current.entriesSource).toBe('server'))

    act(() => {
      result.current.saveProgress('frieren', 12, 1440, 1440, { totalEpisodes: 0 })
      result.current.saveProgress('frieren', 12, 1440, 1440, {
        totalEpisodes: 0,
        status: 'finished',
        episodes: [],
      })
      result.current.saveProgress('frieren', 12, 1440, 1440, {
        totalEpisodes: 0,
        status: 'finished',
        episodes: [{ number: 0 }],
      })
    })

    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setLibraryStatus).not.toHaveBeenCalled()
  })

  it('creates a watching entry for non-final progress without an existing entry', () => {
    catalog.items = [makeAnime({ status: 'airing', totalEpisodes: 28 })]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 2, 120, 1440)
    })

    expect(result.current.entryFor('frieren')).toMatchObject({
      slug: 'frieren',
      status: 'watching',
    })
  })

  it('does not auto-complete a final episode below 95%', () => {
    window.localStorage.setItem(LIB_KEY, JSON.stringify([makeLocalEntry()]))
    catalog.items = [
      makeAnime({
        status: 'finished',
        totalEpisodes: 12,
        episodes: [makeEpisode({ number: 12 })],
      }),
    ]

    const { result } = renderHook(() => useLibrary(), { wrapper })

    act(() => {
      result.current.saveProgress('frieren', 12, 1367, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('watching')

    act(() => {
      result.current.saveProgress('frieren', 12, 1368, 1440)
    })
    expect(result.current.entryFor('frieren')?.status).toBe('done')
  })

  it('treats 95% progress or a later episode as watched', () => {
    window.localStorage.setItem(
      LIB_KEY,
      JSON.stringify([makeLocalEntry(), makeLocalEntry({ slug: 'other' })]),
    )
    window.localStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify([
        makeProgress({ episode: 1, seconds: 1400, duration: 1440 }),
        makeProgress({ slug: 'other', episode: 3, seconds: 30, duration: 1440 }),
      ]),
    )

    const { result } = renderHook(() => useLibrary(), { wrapper })

    expect(result.current.isEpisodeWatched('frieren', 1)).toBe(true)
    expect(result.current.isEpisodeWatched('frieren', 2)).toBe(false)
    expect(result.current.isEpisodeWatched('other', 2)).toBe(true)
    expect(result.current.isEpisodeWatched('other', 3)).toBe(false)
  })

  it('drops a late server response after switching to anonymous', async () => {
    auth.status = 'authenticated'
    const pending = deferred<ReturnType<typeof makeLibraryEntry>[]>()
    api.listLibrary.mockReturnValue(pending.promise)

    const { result, rerender } = renderHook(() => useLibrary(), { wrapper })

    auth.status = 'anonymous'
    rerender()
    expect(result.current.entriesSource).toBe('local')

    pending.resolve([makeLibraryEntry()])
    await Promise.resolve()
    await Promise.resolve()

    expect(result.current.entriesSource).toBe('local')
    expect(result.current.entries).toEqual([])
  })
})
