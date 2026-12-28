import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiSubtitleTrack } from '../../api/types'
import { PgsSubtitleLayer } from './PgsSubtitleLayer'

interface MockRenderer {
  ready: Promise<void>
  renderAtTimestamp: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}

interface MockOptions {
  video?: HTMLVideoElement
  canvas?: HTMLCanvasElement
  subUrl?: string
  workerUrl?: string
  aspectRatio?: string
}

const pgs = vi.hoisted(() => ({
  options: null as MockOptions | null,
  instances: [] as MockRenderer[],
  canvases: [] as HTMLCanvasElement[],
  usedCanvases: new WeakSet<HTMLCanvasElement>(),
  failConstruct: false,
  nextReady: null as Promise<void> | null,
}))

vi.mock('libpgs', () => ({
  PgsRenderer: class MockPgsRenderer implements MockRenderer {
    ready: Promise<void>
    renderAtTimestamp = vi.fn()
    dispose = vi.fn()

    constructor(options: MockOptions) {
      if (pgs.failConstruct) throw new Error('offscreen canvas is unsupported')
      if (options.canvas) {
        if (pgs.usedCanvases.has(options.canvas)) {
          throw new DOMException(
            'Cannot transfer control from a canvas for more than one time.',
            'InvalidStateError',
          )
        }
        pgs.usedCanvases.add(options.canvas)
        pgs.canvases.push(options.canvas)
      }
      pgs.options = options
      this.ready = pgs.nextReady ?? Promise.resolve()
      pgs.instances.push(this)
    }
  },
}))

const track: ApiSubtitleTrack = {
  src: '/media/subtitles/anime/episode/internal-3.sup',
  label: '简体中文 · 内挂',
  language: 'zh-Hans',
  format: 'pgs',
}

function Harness({ subtitles = track }: { subtitles?: ApiSubtitleTrack }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  return (
    <div>
      <video ref={videoRef} />
      <PgsSubtitleLayer videoRef={videoRef} track={subtitles} />
    </div>
  )
}

async function flushReady() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  pgs.options = null
  pgs.instances = []
  pgs.canvases = []
  pgs.usedCanvases = new WeakSet<HTMLCanvasElement>()
  pgs.failConstruct = false
  pgs.nextReady = null
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PgsSubtitleLayer', () => {
  it('mounts libpgs on the canvas and re-renders on seek, rate change, pause, and play', async () => {
    const view = render(<Harness />)
    const video = view.container.querySelector('video')
    const canvas = view.container.querySelector('canvas.player__pgs')
    if (!video || !canvas) throw new Error('video or canvas element not found')

    await flushReady()
    expect(pgs.options).toMatchObject({
      video,
      canvas,
      subUrl: track.src,
      aspectRatio: 'contain',
    })
    expect(pgs.options?.workerUrl).toBeTruthy()
    expect(pgs.instances).toHaveLength(1)
    const renderer = pgs.instances[0]
    if (!renderer) throw new Error('renderer not created')
    expect(renderer.renderAtTimestamp).toHaveBeenCalledWith(0)

    video.currentTime = 12
    fireEvent.seeked(video)
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(12)

    video.currentTime = 15
    fireEvent.rateChange(video)
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(15)

    fireEvent.pause(video)
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(15)
    fireEvent.play(video)
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(15)
    fireEvent.ended(video)
    fireEvent.loadedMetadata(video)

    view.unmount()
    expect(renderer.dispose).toHaveBeenCalledTimes(1)
  })

  it('drives frame sync while playing and cancels the loop on pause and unmount', async () => {
    let frameCallback: FrameRequestCallback | null = null
    const requestFrame = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frameCallback = callback
        return 7
      })
    const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    const view = render(<Harness />)
    const video = view.container.querySelector('video')
    if (!video) throw new Error('video element not found')
    Object.defineProperty(video, 'paused', { configurable: true, get: () => false })

    await flushReady()
    fireEvent.play(video)
    expect(requestFrame).toHaveBeenCalled()
    const renderer = pgs.instances[0]
    if (!renderer) throw new Error('renderer not created')

    video.currentTime = 20
    act(() => frameCallback?.(16))
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(20)

    fireEvent.pause(video)
    expect(cancelFrame).toHaveBeenCalledWith(7)
    video.currentTime = 24
    fireEvent.play(video)
    fireEvent.seeked(video)
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(24)

    view.unmount()
    expect(cancelFrame).toHaveBeenCalled()
  })

  it('uses requestVideoFrameCallback when available', async () => {
    let videoFrameCallback: (() => void) | null = null
    const view = render(<Harness />)
    const video = view.container.querySelector('video')
    if (!video) throw new Error('video element not found')
    Object.defineProperty(video, 'paused', { configurable: true, get: () => false })
    const requestVideoFrame = vi.fn((callback: () => void) => {
      videoFrameCallback = callback
      return 11
    })
    const cancelVideoFrame = vi.fn()
    Object.assign(video, {
      requestVideoFrameCallback: requestVideoFrame,
      cancelVideoFrameCallback: cancelVideoFrame,
    })

    await flushReady()
    fireEvent.play(video)
    expect(requestVideoFrame).toHaveBeenCalledTimes(1)
    const renderer = pgs.instances[0]
    if (!renderer) throw new Error('renderer not created')
    video.currentTime = 30
    act(() => videoFrameCallback?.())
    expect(renderer.renderAtTimestamp).toHaveBeenLastCalledWith(30)

    fireEvent.pause(video)
    expect(cancelVideoFrame).toHaveBeenCalledWith(11)
    view.unmount()
  })

  it('uses a fresh canvas for every effect run under StrictMode', async () => {
    const view = render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    )

    await flushReady()
    expect(pgs.instances).toHaveLength(2)
    expect(pgs.canvases).toHaveLength(2)
    expect(pgs.canvases[0]).not.toBe(pgs.canvases[1])
    expect(pgs.canvases[0]?.isConnected).toBe(false)
    expect(pgs.canvases[1]?.isConnected).toBe(true)
    expect(pgs.instances[0]?.dispose).toHaveBeenCalledTimes(1)
    expect(pgs.instances[1]?.dispose).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    view.unmount()
    expect(pgs.instances[1]?.dispose).toHaveBeenCalledTimes(1)
  })

  it('replaces the canvas when the track changes', async () => {
    const view = render(<Harness />)
    await flushReady()
    const firstCanvas = pgs.canvases[0]
    const nextTrack: ApiSubtitleTrack = {
      ...track,
      src: '/media/subtitles/anime/episode/internal-4.sup',
      label: '繁體中文 · 内挂',
      language: 'zh-Hant',
    }
    view.rerender(<Harness subtitles={nextTrack} />)
    await flushReady()

    expect(pgs.instances).toHaveLength(2)
    expect(pgs.canvases).toHaveLength(2)
    expect(pgs.canvases[0]).not.toBe(pgs.canvases[1])
    expect(firstCanvas?.isConnected).toBe(false)
    expect(pgs.canvases[1]?.isConnected).toBe(true)
    expect(pgs.instances[0]?.dispose).toHaveBeenCalledTimes(1)
    expect(pgs.options).toMatchObject({ canvas: pgs.canvases[1], subUrl: nextTrack.src })
  })

  it('shows an error status and disposes the renderer when PGS loading fails', async () => {
    pgs.nextReady = Promise.reject(new Error('invalid sup'))
    render(<Harness />)

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('PGS 字幕加载失败'))
    expect(pgs.instances[0]?.dispose).toHaveBeenCalledTimes(1)
  })

  it('shows an error status when libpgs fails to construct', async () => {
    pgs.failConstruct = true
    render(<Harness />)

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('PGS 字幕加载失败'))
    expect(pgs.instances).toHaveLength(0)
  })
})
