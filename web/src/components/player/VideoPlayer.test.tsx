import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoPlayer } from './VideoPlayer'

vi.mock('./PgsSubtitleLayer', async () => {
  const React = await import('react')
  return {
    PgsSubtitleLayer: ({ track }: { track: { src: string } }) =>
      React.createElement('div', {
        'data-testid': 'pgs-subtitle-layer',
        'data-src': track.src,
      }),
  }
})

let playSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('VideoPlayer autoPlay', () => {
  it('plays once metadata loads when autoPlay is enabled', () => {
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" autoPlay />,
    )
    const video = container.querySelector('video')
    if (!video) throw new Error('video element not found')

    fireEvent.loadedMetadata(video)
    expect(playSpy).toHaveBeenCalledTimes(1)

    fireEvent.canPlay(video)
    fireEvent.durationChange(video)
    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  it('does not play on load by default', () => {
    const { container } = render(<VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" />)
    const video = container.querySelector('video')
    if (!video) throw new Error('video element not found')

    fireEvent.loadedMetadata(video)
    expect(playSpy).not.toHaveBeenCalled()
  })

  it('hides the poster when showPoster is false and exposes resume after autoplay rejection', async () => {
    playSpy.mockRejectedValueOnce(new Error('NotAllowedError'))
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" autoPlay showPoster={false} />,
    )
    const video = container.querySelector('video')
    const controls = container.querySelector('.player__controls')
    if (!video || !controls) throw new Error('player elements not found')

    expect(container.querySelector('.player__poster-card')).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.loadedMetadata(video)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('.player__poster-card')).not.toBeInTheDocument()
    expect(controls).not.toHaveClass('is-hidden')
    const resumeButton = container.querySelector('.player__resume-play')
    expect(resumeButton).toBeInTheDocument()

    fireEvent.click(resumeButton as HTMLElement)
    expect(playSpy).toHaveBeenCalledTimes(2)
  })
})

describe('VideoPlayer control bar', () => {
  it('removes skip-10s buttons and places next episode beside the enlarged play button', () => {
    const nextLabel = '下一话 · 第 2 话'
    const { container } = render(
      <VideoPlayer
        src="/demo.mp4"
        poster="/cover.jpg"
        title="Demo"
        onNext={vi.fn()}
        nextLabel={nextLabel}
      />,
    )
    const row = container.querySelector('.player__control-row')
    if (!row) throw new Error('control row not found')

    expect(screen.queryByRole('button', { name: '后退 10 秒' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '前进 10 秒' })).not.toBeInTheDocument()

    const buttons = within(row as HTMLElement).getAllByRole('button')
    expect(buttons[0]).toHaveClass('player__btn--play')
    expect(buttons[0]).toHaveAttribute('aria-label', '播放')
    expect(buttons[1]).toHaveAttribute('aria-label', nextLabel)
  })
})

describe('VideoPlayer pointer-driven controls', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  function renderPlayer() {
    const view = render(
      <VideoPlayer
        src="/demo.mp4"
        poster="/cover.jpg"
        title="Demo"
        sourceLabel="API HLS"
        syncBadge={<span>SYNC</span>}
      />,
    )
    const player = view.container.querySelector('.player')
    const controls = view.container.querySelector('.player__controls')
    const top = view.container.querySelector('.player__top')
    if (!player || !controls || !top) throw new Error('player elements not found')
    return { ...view, player, controls, top }
  }

  it('starts hidden, shows on pointer activity, hides after 2s of rest, and hides immediately on leave', () => {
    const { player, controls, top } = renderPlayer()

    expect(controls).toHaveClass('is-hidden')
    expect(top).toHaveClass('is-hidden')
    expect(document.querySelector('.player__source')).not.toBeInTheDocument()

    fireEvent.pointerEnter(player)
    expect(controls).not.toHaveClass('is-hidden')
    expect(top).not.toHaveClass('is-hidden')

    act(() => vi.advanceTimersByTime(1999))
    expect(controls).not.toHaveClass('is-hidden')
    act(() => vi.advanceTimersByTime(1))
    expect(controls).toHaveClass('is-hidden')
    expect(top).toHaveClass('is-hidden')

    fireEvent.pointerMove(player)
    act(() => vi.advanceTimersByTime(1500))
    fireEvent.pointerMove(player)
    act(() => vi.advanceTimersByTime(1500))
    expect(controls).not.toHaveClass('is-hidden')
    act(() => vi.advanceTimersByTime(500))
    expect(controls).toHaveClass('is-hidden')

    fireEvent.pointerEnter(player)
    expect(controls).not.toHaveClass('is-hidden')
    fireEvent.pointerLeave(player)
    expect(controls).toHaveClass('is-hidden')
  })

  it('hides controls on a pointer down outside the player', () => {
    const { player, controls } = renderPlayer()

    fireEvent.pointerEnter(player)
    expect(controls).not.toHaveClass('is-hidden')

    fireEvent.pointerDown(document.body)
    expect(controls).toHaveClass('is-hidden')
  })

  it('reveals controls for keyboard focus and keeps them visible until focus leaves', () => {
    const { controls } = renderPlayer()
    const playButton = screen.getByRole('button', { name: '播放' })
    const matches = vi
      .spyOn(HTMLElement.prototype, 'matches')
      .mockImplementation((selector) => selector === ':focus-visible')

    expect(controls).toHaveClass('is-hidden')
    fireEvent.focus(playButton)
    expect(controls).not.toHaveClass('is-hidden')

    act(() => vi.advanceTimersByTime(2000))
    expect(controls).not.toHaveClass('is-hidden')

    fireEvent.blur(playButton, { relatedTarget: document.body })
    matches.mockRestore()
    expect(controls).toHaveClass('is-hidden')
  })

  it('keeps controls visible while seeking and hides them after release outside the player', () => {
    const { container, player, controls } = renderPlayer()
    const bar = container.querySelector('.player__seek-wrap')
    if (!bar) throw new Error('seek elements not found')
    Object.defineProperty(bar, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    })

    fireEvent.pointerEnter(player)
    fireEvent.pointerDown(bar, { pointerId: 1 })
    act(() => vi.advanceTimersByTime(3000))
    expect(controls).not.toHaveClass('is-hidden')

    fireEvent.pointerLeave(player)
    expect(controls).not.toHaveClass('is-hidden')

    fireEvent.pointerUp(bar)
    expect(controls).toHaveClass('is-hidden')
  })

  it('keeps controls visible while the settings menu is open', () => {
    const { player, controls } = renderPlayer()

    fireEvent.pointerEnter(player)
    fireEvent.click(screen.getByRole('button', { name: '播放设置' }))
    act(() => vi.advanceTimersByTime(3000))
    expect(controls).not.toHaveClass('is-hidden')

    fireEvent.pointerLeave(player)
    expect(controls).toHaveClass('is-hidden')
  })

  it('moves the paused play button to the bottom-right and hides it with the controls', () => {
    const { container, player, controls } = renderPlayer()
    const video = container.querySelector('video')
    if (!video) throw new Error('video element not found')

    expect(container.querySelector('.player__poster-card')).toBeInTheDocument()
    expect(container.querySelector('.player__resume-play')).not.toBeInTheDocument()

    fireEvent.play(video)
    fireEvent.pause(video)
    expect(container.querySelector('.player__center-play')).not.toBeInTheDocument()
    expect(container.querySelector('.player__resume-play')).not.toBeInTheDocument()

    fireEvent.pointerEnter(player)
    expect(controls).not.toHaveClass('is-hidden')
    expect(container.querySelector('.player__resume-play')).toBeInTheDocument()
    expect(container.querySelector('.player__center-play')).not.toBeInTheDocument()

    act(() => vi.advanceTimersByTime(2000))
    expect(controls).toHaveClass('is-hidden')
    expect(container.querySelector('.player__resume-play')).not.toBeInTheDocument()
  })
})

describe('VideoPlayer PGS subtitles', () => {
  it('renders VTT tracks natively and mounts the PGS overlay only when a PGS track is selected', () => {
    const subtitles = [
      {
        src: '/media/subtitles/anime/episode/internal-2.vtt',
        label: '简体中文 · VTT',
        language: 'zh-Hans',
        format: 'vtt',
        default: true,
      },
      {
        src: '/media/subtitles/anime/episode/internal-3.sup',
        label: '繁體中文 · PGS',
        language: 'zh-Hant',
        format: 'pgs',
        default: false,
      },
    ]
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" subtitles={subtitles} />,
    )

    const tracks = container.querySelectorAll('track')
    expect(tracks).toHaveLength(1)
    expect(tracks[0]).toHaveAttribute('src', subtitles[0]?.src)
    expect(screen.queryByTestId('pgs-subtitle-layer')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '播放设置' }))
    fireEvent.click(screen.getByRole('button', { name: '繁體中文 · PGS' }))
    expect(screen.getByTestId('pgs-subtitle-layer')).toHaveAttribute('data-src', subtitles[1]?.src)

    fireEvent.click(screen.getByRole('button', { name: '简体中文 · VTT' }))
    expect(screen.queryByTestId('pgs-subtitle-layer')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '繁體中文 · PGS' }))
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByTestId('pgs-subtitle-layer')).not.toBeInTheDocument()
  })

  it('mounts the PGS overlay when the default subtitle track is PGS', () => {
    const { container } = render(
      <VideoPlayer
        src="/demo.mp4"
        poster="/cover.jpg"
        title="Demo"
        subtitles={[
          {
            src: '/media/subtitles/anime/episode/internal-3.sup',
            label: '简体中文 · PGS',
            language: 'zh-Hans',
            format: 'pgs',
            default: true,
          },
        ]}
      />,
    )

    expect(container.querySelectorAll('track')).toHaveLength(0)
    expect(screen.getByTestId('pgs-subtitle-layer')).toHaveAttribute(
      'data-src',
      '/media/subtitles/anime/episode/internal-3.sup',
    )
  })
})

describe('VideoPlayer volume popover', () => {
  it('opens upward on hover or focus, closes on leave, and keeps click-to-mute', () => {
    const { container } = render(<VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" />)
    const volume = container.querySelector('.player__volume')
    const video = container.querySelector('video')
    if (!volume || !video) throw new Error('volume elements not found')

    const muteButton = screen.getByRole('button', { name: '静音' })
    const range = screen.getByRole('slider', { name: '音量' })
    expect(volume).not.toHaveClass('is-open')
    expect(range).toHaveAttribute('aria-orientation', 'vertical')
    expect(range.style.getPropertyValue('--volume-progress')).toBe('90%')

    fireEvent.pointerEnter(volume)
    expect(volume).toHaveClass('is-open')
    fireEvent.pointerLeave(volume)
    expect(volume).not.toHaveClass('is-open')

    fireEvent.focus(muteButton)
    expect(volume).toHaveClass('is-open')
    fireEvent.click(muteButton)
    expect(video.muted).toBe(true)

    fireEvent.change(range, { target: { value: '0.4' } })
    expect(video.volume).toBeCloseTo(0.4)
    expect(video.muted).toBe(false)
    expect(range.style.getPropertyValue('--volume-progress')).toBe('40%')
  })
})

describe('VideoPlayer page-wide shortcuts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('maps keys from blank page areas without revealing hidden controls', () => {
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" pageShortcuts />,
    )
    const video = container.querySelector('video')
    const controls = container.querySelector('.player__controls')
    if (!video || !controls) throw new Error('player elements not found')
    Object.defineProperty(video, 'duration', { configurable: true, value: 100 })
    video.currentTime = 20

    expect(controls).toHaveClass('is-hidden')
    fireEvent.keyDown(document.body, { code: 'Space', key: ' ' })
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(controls).toHaveClass('is-hidden')

    fireEvent.keyDown(document.body, { key: 'ArrowLeft', code: 'ArrowLeft' })
    expect(video.currentTime).toBe(15)

    expect(video.volume).toBe(1)
    fireEvent.keyDown(document.body, { key: 'ArrowDown', code: 'ArrowDown' })
    expect(video.volume).toBeCloseTo(0.95)

    fireEvent.keyDown(document.body, { key: 'm', code: 'KeyM' })
    expect(video.muted).toBe(true)
  })

  it('keeps shortcuts active on buttons but ignores editable controls', () => {
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" pageShortcuts />,
    )
    const video = container.querySelector('video')
    if (!video) throw new Error('video element not found')
    const button = document.createElement('button')
    const input = document.createElement('input')
    document.body.append(button, input)

    fireEvent.keyDown(button, { code: 'Space', key: ' ' })
    expect(playSpy).toHaveBeenCalledTimes(1)

    input.focus()
    fireEvent.keyDown(input, { code: 'Space', key: ' ' })
    fireEvent.keyDown(input, { key: 'ArrowDown', code: 'ArrowDown' })
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(video.volume).toBe(1)

    input.blur()
    const range = screen.getByRole('slider', { name: '音量' })
    range.focus()
    fireEvent.keyDown(range, { key: 'ArrowDown', code: 'ArrowDown' })
    expect(video.volume).toBe(1)

    button.remove()
    input.remove()
  })

  it('keeps room-style shortcuts gated by hover when pageShortcuts is off', () => {
    const { container } = render(<VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" />)
    const player = container.querySelector('.player')
    if (!player) throw new Error('player element not found')

    fireEvent.keyDown(document.body, { code: 'Space', key: ' ' })
    expect(playSpy).not.toHaveBeenCalled()

    fireEvent.pointerEnter(player)
    fireEvent.keyDown(document.body, { code: 'Space', key: ' ' })
    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  it('holds ArrowRight for temporary 2x speed and restores on keyup', () => {
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" pageShortcuts />,
    )
    const video = container.querySelector('video')
    if (!video) throw new Error('video element not found')

    fireEvent.keyDown(document.body, { key: 'ArrowRight', code: 'ArrowRight' })
    act(() => vi.advanceTimersByTime(350))
    expect(video.playbackRate).toBe(2)
    expect(container.querySelector('.player__hud .player__rate-boost')).toBeInTheDocument()

    fireEvent.keyUp(document.body, { key: 'ArrowRight', code: 'ArrowRight' })
    expect(video.playbackRate).toBe(1)
  })

  it('shows a fading volume HUD for keyboard volume and mute shortcuts', () => {
    const { container } = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" pageShortcuts />,
    )
    const video = container.querySelector('video')
    const hud = container.querySelector('.player__volume-hud')
    if (!video || !hud) throw new Error('volume HUD elements not found')
    video.volume = 0.9

    expect(hud).not.toHaveClass('is-visible')
    expect(hud).toHaveAttribute('aria-hidden', 'true')

    fireEvent.keyDown(document.body, { key: 'ArrowUp', code: 'ArrowUp' })
    expect(video.volume).toBeCloseTo(0.95)
    expect(video.muted).toBe(false)
    expect(hud).toHaveClass('is-visible')
    expect(hud).toHaveTextContent('95%')
    expect(hud).toHaveAttribute('aria-hidden', 'false')
    expect(hud.querySelector('svg')).toHaveClass('lucide-volume-2')

    act(() => vi.advanceTimersByTime(1199))
    expect(hud).toHaveClass('is-visible')
    act(() => vi.advanceTimersByTime(1))
    expect(hud).not.toHaveClass('is-visible')

    fireEvent.keyDown(document.body, { key: 'ArrowDown', code: 'ArrowDown' })
    expect(video.volume).toBeCloseTo(0.9)
    act(() => vi.advanceTimersByTime(500))
    fireEvent.keyDown(document.body, { key: 'ArrowDown', code: 'ArrowDown' })
    expect(video.volume).toBeCloseTo(0.85)
    act(() => vi.advanceTimersByTime(1000))
    expect(hud).toHaveClass('is-visible')
    act(() => vi.advanceTimersByTime(200))
    expect(hud).not.toHaveClass('is-visible')

    fireEvent.keyDown(document.body, { key: 'm', code: 'KeyM' })
    expect(video.muted).toBe(true)
    expect(hud).toHaveTextContent('0%')
    expect(hud.querySelector('svg')).toHaveClass('lucide-volume-x')
    fireEvent.keyDown(document.body, { key: 'm', code: 'KeyM' })
    expect(video.muted).toBe(false)
    expect(hud).toHaveTextContent('85%')
    fireEvent.keyDown(document.body, { key: 'm', code: 'KeyM' })
    expect(video.muted).toBe(true)

    fireEvent.keyDown(document.body, { key: 'ArrowUp', code: 'ArrowUp' })
    expect(video.volume).toBeCloseTo(0.05)
    expect(video.muted).toBe(false)
    expect(hud).toHaveTextContent('5%')
    expect(hud.querySelector('svg')).toHaveClass('lucide-volume-1')

    fireEvent.keyDown(document.body, { key: 'ArrowDown', code: 'ArrowDown' })
    expect(video.volume).toBe(0)
    expect(video.muted).toBe(true)
    expect(hud).toHaveTextContent('0%')
    expect(hud.querySelector('svg')).toHaveClass('lucide-volume-x')
  })
})
