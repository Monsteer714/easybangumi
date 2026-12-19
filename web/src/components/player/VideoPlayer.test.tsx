import { cleanup, fireEvent, render } from '@testing-library/react'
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
