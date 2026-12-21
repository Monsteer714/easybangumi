import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoPlayer } from './VideoPlayer'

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
})

describe('VideoPlayer pointer-driven controls', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  function renderPlayer() {
    const view = render(
      <VideoPlayer src="/demo.mp4" poster="/cover.jpg" title="Demo" sourceLabel="API HLS" />,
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
