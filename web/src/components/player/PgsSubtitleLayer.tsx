import { useEffect, useRef, useState, type RefObject } from 'react'
import { PgsRenderer } from 'libpgs'
import pgsWorkerUrl from 'libpgs/dist/libpgs.worker.js?url'
import type { ApiSubtitleTrack } from '../../api/types'

interface PgsSubtitleLayerProps {
  videoRef: RefObject<HTMLVideoElement | null>
  track: ApiSubtitleTrack
}

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

export function PgsSubtitleLayer({ videoRef, track }: PgsSubtitleLayerProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const video = videoRef.current
    const host = hostRef.current
    if (!video || !host) return

    // libpgs calls transferControlToOffscreen(), which permanently binds a
    // canvas to one renderer. Use a fresh canvas for each effect run so React
    // StrictMode remounts and track switches never reuse a transferred canvas.
    const canvas = document.createElement('canvas')
    canvas.className = 'player__pgs'
    canvas.setAttribute('aria-hidden', 'true')
    host.replaceChildren(canvas)

    let disposed = false
    let renderer: PgsRenderer | null = null
    let rafId: number | null = null
    let frameId: number | null = null
    let syncing = false
    const frameVideo = video as FrameCallbackVideo
    setError(null)

    const render = () => {
      if (disposed || !renderer) return
      renderer.renderAtTimestamp(video.currentTime || 0)
    }

    const stopSync = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      if (frameId !== null && typeof frameVideo.cancelVideoFrameCallback === 'function') {
        frameVideo.cancelVideoFrameCallback(frameId)
      }
      frameId = null
      syncing = false
    }

    const scheduleSync = () => {
      if (disposed || syncing || !renderer || video.paused || video.ended) return
      syncing = true
      if (typeof frameVideo.requestVideoFrameCallback === 'function') {
        frameId = frameVideo.requestVideoFrameCallback(() => {
          syncing = false
          if (disposed || video.paused || video.ended) return
          render()
          scheduleSync()
        })
      } else {
        rafId = window.requestAnimationFrame(() => {
          syncing = false
          if (disposed || video.paused || video.ended) return
          render()
          scheduleSync()
        })
      }
    }

    const onPlay = () => {
      render()
      scheduleSync()
    }
    const onPause = () => {
      stopSync()
      render()
    }
    const onSeeked = () => {
      render()
      if (!video.paused) scheduleSync()
    }
    const onRateChange = () => {
      render()
      if (!video.paused) scheduleSync()
    }
    const onLoadedMetadata = () => render()
    const onEnded = () => {
      stopSync()
      render()
    }

    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('ratechange', onRateChange)
    video.addEventListener('loadedmetadata', onLoadedMetadata)
    video.addEventListener('ended', onEnded)

    const start = async () => {
      let next: PgsRenderer | null = null
      try {
        next = new PgsRenderer({
          video,
          canvas,
          subUrl: track.src,
          workerUrl: pgsWorkerUrl,
          aspectRatio: 'contain',
        })
        renderer = next
        await next.ready
      } catch {
        if (disposed || (next && renderer !== next)) return
        renderer = null
        next?.dispose()
        setError('PGS 字幕加载失败')
        return
      }
      if (disposed || renderer !== next) return
      render()
      if (!video.paused) scheduleSync()
    }

    void start()

    return () => {
      disposed = true
      stopSync()
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('ratechange', onRateChange)
      video.removeEventListener('loadedmetadata', onLoadedMetadata)
      video.removeEventListener('ended', onEnded)
      const current = renderer
      renderer = null
      current?.dispose()
      canvas.remove()
    }
  }, [track.src, videoRef])

  return (
    <>
      <div ref={hostRef} className="player__pgs-host" aria-hidden="true" />
      {error && (
        <div className="player__pgs-error" role="status">
          {error}
        </div>
      )}
    </>
  )
}
