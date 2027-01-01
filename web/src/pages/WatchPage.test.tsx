import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiPlaybackResponse, ApiSubtitleTrack, ApiUser } from '../api/types'
import { ApiError } from '../api/client'
import type { AuthStatus } from '../context/AuthContext'
import type { ProgressEntry } from '../types'
import { WatchPage } from './WatchPage'
import { makeAnime, makeEpisode, makePlaybackReady, makeProgress } from '../test/factories'
import { deferred } from '../test/deferred'

interface CapturedPlayerProps {
  src: string
  startTime?: number
  autoPlay?: boolean
  showPoster?: boolean
  subtitles?: ApiSubtitleTrack[]
  sourceLabel?: string
  pageShortcuts?: boolean
  onProgress?: (seconds: number, duration: number) => void
  onEnded?: () => void
  onPause?: () => void
  onSeeked?: (time: number) => void
}

const playerState = vi.hoisted(() => ({
  props: null as CapturedPlayerProps | null,
}))

const playbackApi = vi.hoisted(() => ({
  getPlaybackByAnimeEpisode: vi.fn(),
}))

const catalogApi = vi.hoisted(() => ({
  getAnime: vi.fn(),
}))

const libraryApi = vi.hoisted(() => ({
  saveProgress: vi.fn(),
}))

const auth = vi.hoisted(() => ({
  status: 'authenticated' as AuthStatus,
  user: { id: 'u1', username: 'admin', name: 'Admin', role: 'ADMIN' } as ApiUser,
  refresh: vi.fn(),
}))

const library = vi.hoisted(() => ({
  entry: null as { slug: string; status: 'watching' | 'wish' | 'done'; addedAt: number } | null,
  progress: null as ProgressEntry | null,
  watched: false,
  toggleFollow: vi.fn(() => true),
  setStatus: vi.fn(),
  saveProgress: vi.fn(),
}))

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
}))

const toast = vi.hoisted(() => vi.fn())

vi.mock('../api/playback', () => playbackApi)
vi.mock('../api/catalog', () => catalogApi)
vi.mock('../api/library', () => libraryApi)

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: auth.status === 'authenticated' ? auth.user : null,
    status: auth.status,
    refresh: auth.refresh,
  }),
}))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    entryFor: () => library.entry,
    toggleFollow: library.toggleFollow,
    setStatus: library.setStatus,
    saveProgress: library.saveProgress,
    progressFor: () => library.progress,
    isEpisodeWatched: () => library.watched,
  }),
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => ({ items: catalog.items }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast }),
}))

vi.mock('../components/player/VideoPlayer', async () => {
  const React = await import('react')
  return {
    VideoPlayer: (props: CapturedPlayerProps) => {
      playerState.props = props
      return React.createElement('div', {
        'data-testid': 'player',
        'data-src': props.src,
        'data-start': props.startTime === undefined ? undefined : String(props.startTime),
        'data-source-label': props.sourceLabel,
      })
    },
  }
})

function renderWatch(path = '/watch/frieren/1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/watch/:slug/:ep" element={<WatchPage />} />
        <Route path="/login" element={<div>login page</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

function animeWithEpisodes(count = 12) {
  return makeAnime({
    airedEpisodes: count,
    totalEpisodes: 28,
    episodes: Array.from({ length: count }, (_, index) =>
      makeEpisode({ number: index + 1, title: `第 ${index + 1} 话` }),
    ),
  })
}

beforeEach(() => {
  playbackApi.getPlaybackByAnimeEpisode.mockReset()
  playbackApi.getPlaybackByAnimeEpisode.mockResolvedValue(makePlaybackReady())
  catalogApi.getAnime.mockReset()
  catalogApi.getAnime.mockRejectedValue(new Error('detail unavailable'))
  libraryApi.saveProgress.mockReset().mockResolvedValue({})
  auth.status = 'authenticated'
  auth.user = { id: 'u1', username: 'admin', name: 'Admin', role: 'ADMIN' }
  auth.refresh.mockReset()
  library.entry = null
  library.progress = null
  library.watched = false
  library.toggleFollow.mockReset().mockReturnValue(true)
  library.setStatus.mockReset()
  library.saveProgress.mockReset()
  playerState.props = null
  toast.mockReset()
  catalog.items = [animeWithEpisodes()]
})

describe('WatchPage playback source', () => {
  it('asks anonymous visitors to sign in without requesting playback', async () => {
    auth.status = 'anonymous'

    renderWatch()

    expect(await screen.findByText('登录后观看')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '去登录' })).toHaveAttribute(
      'href',
      '/login?from=%2Fwatch%2Ffrieren%2F1',
    )
    expect(playbackApi.getPlaybackByAnimeEpisode).not.toHaveBeenCalled()
  })

  it('shows a loading gate while the playback request is pending', async () => {
    playbackApi.getPlaybackByAnimeEpisode.mockReturnValue(deferred<ApiPlaybackResponse>().promise)

    renderWatch()

    expect(await screen.findByText('正在读取片源')).toBeInTheDocument()
  })

  it('passes the HLS source, subtitles, and source label to the player', async () => {
    const subtitles: ApiSubtitleTrack[] = [
      { src: 'http://media.local/subtitles/1.vtt', label: '简体中文', lang: 'zh' },
    ]
    playbackApi.getPlaybackByAnimeEpisode.mockResolvedValue(
      makePlaybackReady({ hlsUrl: 'http://media.local/hls.m3u8', subtitles }),
    )

    renderWatch()

    const player = await screen.findByTestId('player')
    expect(player).toHaveAttribute('data-src', 'http://media.local/hls.m3u8')
    expect(player).toHaveAttribute('data-source-label', 'API HLS · 1080P')
    expect(playerState.props?.pageShortcuts).toBe(true)
    expect(playerState.props?.autoPlay).toBe(true)
    expect(playerState.props?.showPoster).toBe(false)
    expect(playerState.props?.subtitles).toEqual(subtitles)
    expect(playbackApi.getPlaybackByAnimeEpisode).toHaveBeenCalledWith(
      'frieren',
      1,
      expect.anything(),
    )
  })

  it('uses a direct source when the API does not provide HLS', async () => {
    playbackApi.getPlaybackByAnimeEpisode.mockResolvedValue(
      makePlaybackReady({ hlsUrl: null, directUrl: 'http://media.local/direct.mp4' }),
    )

    renderWatch()

    const player = await screen.findByTestId('player')
    expect(player).toHaveAttribute('data-src', 'http://media.local/direct.mp4')
    expect(player).toHaveAttribute('data-source-label', 'API 直连 · 1080P')
  })

  it('shows the unavailable gate when a ready response has no usable URL', async () => {
    playbackApi.getPlaybackByAnimeEpisode.mockResolvedValue(
      makePlaybackReady({ hlsUrl: null, directUrl: null }),
    )

    renderWatch()

    expect(await screen.findByText('暂无可播放片源')).toBeInTheDocument()
    expect(screen.queryByTestId('player')).not.toBeInTheDocument()
  })

  it('retries a processing source and plays once it becomes ready', async () => {
    playbackApi.getPlaybackByAnimeEpisode
      .mockResolvedValueOnce({ ready: false, reason: 'processing' })
      .mockResolvedValueOnce(makePlaybackReady())

    renderWatch()

    expect(await screen.findByText('这一集正在处理')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '重新检查' }))

    const player = await screen.findByTestId('player')
    expect(player).toHaveAttribute('data-src', 'http://media.local/hls/frieren/1/master.m3u8')
    expect(playbackApi.getPlaybackByAnimeEpisode).toHaveBeenCalledTimes(2)
  })

  it('shows the failed gate when media processing failed', async () => {
    playbackApi.getPlaybackByAnimeEpisode.mockResolvedValue({
      ready: false,
      reason: 'failed',
      error: 'ffmpeg exited with code 1',
    })

    renderWatch()

    expect(await screen.findByText('媒体处理失败')).toBeInTheDocument()
  })

  it('locks an unaired episode without requesting playback', async () => {
    renderWatch('/watch/frieren/99')

    expect(await screen.findByText('这一话还没有播出')).toBeInTheDocument()
    expect(playbackApi.getPlaybackByAnimeEpisode).not.toHaveBeenCalled()
  })

  it('refreshes the session when playback returns 401', async () => {
    playbackApi.getPlaybackByAnimeEpisode.mockRejectedValue(new ApiError(401, 'unauthorized', null))

    renderWatch()

    expect(await screen.findByText('暂无可播放片源')).toBeInTheDocument()
    await waitFor(() => expect(auth.refresh).toHaveBeenCalledTimes(1))
  })

  it('ignores a stale response after switching episodes', async () => {
    const first = deferred<ApiPlaybackResponse>()
    const second = deferred<ApiPlaybackResponse>()

    playbackApi.getPlaybackByAnimeEpisode.mockImplementation((_slug: string, episode: number) =>
      episode === 1 ? first.promise : second.promise,
    )

    renderWatch()

    await userEvent.click(screen.getByRole('link', { name: /02/ }))
    second.resolve(makePlaybackReady({ hlsUrl: 'http://media.local/hls/2.m3u8' }))

    const player = await screen.findByTestId('player')
    expect(player).toHaveAttribute('data-src', 'http://media.local/hls/2.m3u8')

    first.resolve(makePlaybackReady({ hlsUrl: 'http://media.local/hls/1.m3u8' }))
    await waitFor(() =>
      expect(screen.getByTestId('player')).toHaveAttribute(
        'data-src',
        'http://media.local/hls/2.m3u8',
      ),
    )
  })

  it('throttles progress writes but forces the final completed write', async () => {
    renderWatch()
    await screen.findByTestId('player')

    act(() => {
      playerState.props?.onProgress?.(20, 1440)
    })

    expect(library.saveProgress).toHaveBeenCalledWith('frieren', 1, 20, 1440)
    expect(libraryApi.saveProgress).toHaveBeenCalledWith(
      'ep-1',
      {
        positionSec: 20,
        durationSec: 1440,
        completed: false,
        clientUpdatedAt: expect.any(String),
      },
      expect.anything(),
    )

    act(() => {
      playerState.props?.onProgress?.(30, 1440)
    })
    expect(library.saveProgress).toHaveBeenCalledTimes(2)
    expect(libraryApi.saveProgress).toHaveBeenCalledTimes(1)

    act(() => {
      playerState.props?.onSeeked?.(100)
    })
    expect(library.saveProgress).toHaveBeenLastCalledWith('frieren', 1, 100, 1440)

    act(() => {
      playerState.props?.onEnded?.()
    })
    expect(libraryApi.saveProgress).toHaveBeenLastCalledWith(
      'ep-1',
      {
        positionSec: 1440,
        durationSec: 1440,
        completed: true,
        clientUpdatedAt: expect.any(String),
      },
      expect.anything(),
    )
  })

  it('resumes from saved progress and resets near-complete episodes', async () => {
    library.progress = makeProgress({ seconds: 1295, duration: 1440 })

    const first = renderWatch()
    expect(await screen.findByTestId('player')).toHaveAttribute('data-start', '1295')
    first.unmount()

    library.progress = makeProgress({ seconds: 1296, duration: 1440 })
    renderWatch()

    expect(await screen.findByTestId('player')).toHaveAttribute('data-start', '0')
  })

  it('resumes unfollowed progress returned by the playback API', async () => {
    library.progress = null
    playbackApi.getPlaybackByAnimeEpisode.mockResolvedValue(
      makePlaybackReady({
        progress: {
          positionSec: 300,
          durationSec: 1440,
          completed: false,
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      }),
    )

    renderWatch()

    await waitFor(() => expect(screen.getByTestId('player')).toHaveAttribute('data-start', '300'))
  })

  it('omits the episode eyebrow and metadata lines from the watch header', async () => {
    library.watched = true
    renderWatch()
    await screen.findByTestId('player')

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('第 1 话')
    expect(document.querySelector('.watch-head__jp')).toHaveTextContent('冒険の終わり')
    expect(document.querySelector('.watch-head__eyebrow')).not.toBeInTheDocument()
    expect(document.querySelector('.watch-head__meta')).not.toBeInTheDocument()
    expect(screen.queryByText('已看')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '奇幻 / 冒险' })).not.toBeInTheDocument()
  })

  it('replaces the old info panel with the anime card below the episode header', async () => {
    renderWatch()
    await screen.findByTestId('player')

    const card = document.querySelector('.watch-anime-card')
    const watchHead = document.querySelector('.watch-head')
    expect(card).toBeInTheDocument()
    expect(document.querySelector('.watch-info')).not.toBeInTheDocument()
    expect(watchHead?.nextElementSibling).toBe(card)
    expect(card).toHaveTextContent('葬送的芙莉莲')
    expect(card).toHaveTextContent('勇者一行击败魔王后的故事。')
    expect(card).toHaveTextContent('2023 年')
    expect(card).toHaveTextContent('9.1 分')
    expect(card?.querySelector('img')).toHaveAttribute('src', '/covers/frieren.jpg')
    expect(card).not.toHaveTextContent('Madhouse')
    expect(card).not.toHaveTextContent('Manga')
    expect(card).not.toHaveTextContent('奇幻')
  })

  it('shows fallbacks for missing anime card fields', async () => {
    catalog.items = [
      makeAnime({
        year: null,
        rating: 0,
        synopsis: '',
        episodes: [makeEpisode({ number: 1, title: '第 1 话' })],
      }),
    ]
    renderWatch()
    await screen.findByTestId('player')

    const card = document.querySelector('.watch-anime-card')
    expect(card).toHaveTextContent('年份待定')
    expect(card).toHaveTextContent('暂无评分')
    expect(card).toHaveTextContent('暂无简介')
  })

  it('replaces the follow button with a three-state status toggle in the anime card', async () => {
    renderWatch()
    await screen.findByTestId('player')

    const group = screen.getByRole('radiogroup', { name: '葬送的芙莉莲追番状态' })
    expect(
      within(group)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['未追番', '追番中', '已看完'])
    expect(within(group).getByRole('radio', { name: '未追番' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(within(group).getByRole('radio', { name: '未追番' })).toHaveAttribute('tabindex', '0')
    expect(within(group).getByRole('radio', { name: '追番中' })).toHaveAttribute('tabindex', '-1')
    expect(document.querySelector('.watch-head__actions')?.textContent).not.toContain('追番')
  })

  it('switches from free to followed or completed and shows the matching toast', async () => {
    renderWatch()
    await screen.findByTestId('player')

    await userEvent.click(screen.getByRole('radio', { name: '追番中' }))
    expect(library.setStatus).toHaveBeenLastCalledWith('frieren', 'watching')
    expect(toast).toHaveBeenLastCalledWith('已将《葬送的芙莉莲》加入追番')

    await userEvent.click(screen.getByRole('radio', { name: '已看完' }))
    expect(library.setStatus).toHaveBeenLastCalledWith('frieren', 'done')
    expect(toast).toHaveBeenLastCalledWith('已将《葬送的芙莉莲》标记为已看完')
    expect(library.saveProgress).not.toHaveBeenCalled()
    expect(library.toggleFollow).not.toHaveBeenCalled()
  })

  it('shows the current status and is a no-op when the active state is chosen again', async () => {
    library.entry = { slug: 'frieren', status: 'watching', addedAt: 1 }
    renderWatch()
    await screen.findByTestId('player')

    const watching = screen.getByRole('radio', { name: '追番中' })
    expect(watching).toHaveAttribute('aria-checked', 'true')
    expect(watching).toHaveAttribute('tabindex', '0')

    await userEvent.click(watching)
    expect(library.setStatus).not.toHaveBeenCalled()
    expect(library.toggleFollow).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('normalizes a WISH entry to WATCHING only when the followed position is clicked', async () => {
    library.entry = { slug: 'frieren', status: 'wish', addedAt: 1 }
    renderWatch()
    await screen.findByTestId('player')

    const watching = screen.getByRole('radio', { name: '追番中' })
    expect(watching).toHaveAttribute('aria-checked', 'true')
    expect(library.setStatus).not.toHaveBeenCalled()

    await userEvent.click(watching)
    expect(library.setStatus).toHaveBeenCalledWith('frieren', 'watching')
    expect(toast).toHaveBeenCalledWith('已将《葬送的芙莉莲》加入追番')
  })

  it('reverses completed and followed states back to free', async () => {
    library.entry = { slug: 'frieren', status: 'done', addedAt: 1 }
    renderWatch()
    await screen.findByTestId('player')

    expect(screen.getByRole('radio', { name: '已看完' })).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByRole('radio', { name: '追番中' }))
    expect(library.setStatus).toHaveBeenCalledWith('frieren', 'watching')
    expect(toast).toHaveBeenLastCalledWith('已将《葬送的芙莉莲》加入追番')

    library.setStatus.mockClear()
    toast.mockClear()
    await userEvent.click(screen.getByRole('radio', { name: '未追番' }))
    expect(library.toggleFollow).toHaveBeenCalledWith('frieren')
    expect(toast).toHaveBeenCalledWith('已取消追番《葬送的芙莉莲》')
    expect(library.setStatus).not.toHaveBeenCalled()
  })

  it('supports arrow, Home, and End keys in the status radio group', async () => {
    renderWatch()
    await screen.findByTestId('player')

    const group = screen.getByRole('radiogroup', { name: '葬送的芙莉莲追番状态' })
    const free = within(group).getByRole('radio', { name: '未追番' })
    const done = within(group).getByRole('radio', { name: '已看完' })
    free.focus()

    await userEvent.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '追番中' }))
    expect(library.setStatus).toHaveBeenLastCalledWith('frieren', 'watching')

    await userEvent.keyboard('{End}')
    expect(document.activeElement).toBe(done)
    expect(library.setStatus).toHaveBeenLastCalledWith('frieren', 'done')

    await userEvent.keyboard('{Home}')
    expect(document.activeElement).toBe(free)
  })

  it('links back to the index instead of the removed detail page', async () => {
    renderWatch()
    await screen.findByTestId('player')

    expect(screen.getByRole('link', { name: '番剧索引' })).toHaveAttribute('href', '/index')
    expect(screen.queryByRole('link', { name: /查看作品详情/ })).not.toBeInTheDocument()
  })

  it('renders the empty detail state when neither catalog nor API has the anime', async () => {
    catalog.items = []
    catalogApi.getAnime.mockRejectedValue(new Error('missing'))

    renderWatch('/watch/missing/1')

    expect(await screen.findByText('找不到这部番')).toBeInTheDocument()
  })
})
