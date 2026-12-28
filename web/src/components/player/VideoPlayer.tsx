import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import {
  Loader2,
  Maximize,
  MessageSquare,
  MessageSquareOff,
  Minimize,
  Pause,
  PanelRightClose,
  PanelRightOpen,
  PictureInPicture2,
  Play,
  RotateCcw,
  Settings,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import type Hls from 'hls.js'
import type { ApiSubtitleTrack } from '../../api/types'
import type { DanmakuItem } from '../../types'
import { clamp, cx, formatTime } from '../../lib/format'
import { DanmakuLayer } from './DanmakuLayer'
import { PgsSubtitleLayer } from './PgsSubtitleLayer'

export interface VideoPlayerHandle {
  play: () => void
  pause: () => void
  seek: (time: number) => void
  getTime: () => number
  isPaused: () => boolean
}

interface VideoPlayerProps {
  src: string
  fallbackSrc?: string
  poster: string
  title: string
  startTime?: number
  autoPlay?: boolean
  danmaku?: DanmakuItem[]
  danmakuEnabled?: boolean
  onToggleDanmaku?: () => void
  onProgress?: (current: number, duration: number) => void
  onPlay?: () => void
  onPause?: () => void
  onSeeked?: (time: number) => void
  onEnded?: () => void
  onNext?: () => void
  nextLabel?: string
  syncBadge?: ReactNode
  sourceLabel?: string
  qualityLabel?: string
  subtitles?: ApiSubtitleTrack[]
  hideResumeHint?: boolean
  playbackLocked?: boolean
  pageShortcuts?: boolean
  showPoster?: boolean
  wide?: boolean
  onToggleWide?: () => void
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const RATE_BOOST = 2
const RATE_BOOST_HOLD_MS = 350
const POINTER_IDLE_MS = 2000
const EMPTY_SUBTITLES: ApiSubtitleTrack[] = []

type VolumeRangeStyle = CSSProperties & { '--volume-progress': string }

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    src,
    fallbackSrc,
    poster,
    title,
    startTime = 0,
    autoPlay = false,
    danmaku = [],
    danmakuEnabled = true,
    onToggleDanmaku,
    onProgress,
    onPlay,
    onPause,
    onSeeked,
    onEnded,
    onNext,
    nextLabel = '下一话',
    syncBadge,
    sourceLabel,
    qualityLabel,
    subtitles = EMPTY_SUBTITLES,
    hideResumeHint = false,
    playbackLocked = false,
    pageShortcuts = false,
    showPoster = true,
    wide = false,
    onToggleWide,
  },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const seededRef = useRef(false)
  const autoPlayPendingRef = useRef(false)
  const autoPlayRef = useRef(autoPlay)
  autoPlayRef.current = autoPlay
  const lastEmitRef = useRef(0)
  const hoverRef = useRef(false)
  const pointerInsideRef = useRef(false)
  const seekingRef = useRef(false)
  const keyboardFocusRef = useRef(false)
  const holdControlsRef = useRef(false)
  const wasAutoPlayBlockedRef = useRef(false)
  const hideControlsTimerRef = useRef<number | null>(null)
  const volumeHudTimerRef = useRef<number | null>(null)
  const rateBoostTimerRef = useRef<number | null>(null)
  const rateBoostPreviousRef = useRef<number | null>(null)
  const playbackLockedRef = useRef(playbackLocked)
  playbackLockedRef.current = playbackLocked
  const pageShortcutsRef = useRef(pageShortcuts)
  pageShortcutsRef.current = pageShortcuts

  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [volume, setVolume] = useState(0.9)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [rateBoostActive, setRateBoostActive] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(false)
  const [volumeOpen, setVolumeOpen] = useState(false)
  const [autoPlayBlocked, setAutoPlayBlocked] = useState(false)
  const [volumeHud, setVolumeHud] = useState({ percent: 0, muted: true })
  const [volumeHudVisible, setVolumeHudVisible] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState(false)
  const [ended, setEnded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [selectedSubtitle, setSelectedSubtitle] = useState<string | null>(
    () => subtitles.find((track) => track.default)?.src ?? subtitles[0]?.src ?? null,
  )
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  holdControlsRef.current = settingsOpen || volumeOpen || autoPlayBlocked

  const fallbackHref = useMemo(() => {
    if (!fallbackSrc) return null
    try {
      return new URL(fallbackSrc, window.location.href).href
    } catch {
      return null
    }
  }, [fallbackSrc])

  const textSubtitles = useMemo(
    () => subtitles.filter((track) => track.format !== 'pgs'),
    [subtitles],
  )
  const pgsTrack = useMemo(
    () =>
      subtitles.find((track) => track.src === selectedSubtitle && track.format === 'pgs') ?? null,
    [subtitles, selectedSubtitle],
  )

  const handlers = useRef({ onProgress, onPlay, onPause, onSeeked, onEnded })
  handlers.current = { onProgress, onPlay, onPause, onSeeked, onEnded }

  const requestPlay = useCallback(() => {
    const video = videoRef.current
    if (!video || !video.paused) return
    const playRequest = video.play()
    if (!playRequest) return
    void playRequest.then(
      () => setAutoPlayBlocked(false),
      () => {
        if (!video.paused) return
        setAutoPlayBlocked(true)
        setControlsVisible(true)
        setSettingsOpen(false)
        setVolumeOpen(false)
      },
    )
  }, [])

  const announceVolume = useCallback((value: number, isMuted: boolean) => {
    const percent = isMuted ? 0 : Math.round(clamp(value, 0, 1) * 100)
    setVolumeHud({ percent, muted: isMuted || percent === 0 })
    setVolumeHudVisible(true)
    if (volumeHudTimerRef.current !== null) {
      window.clearTimeout(volumeHudTimerRef.current)
    }
    volumeHudTimerRef.current = window.setTimeout(() => {
      volumeHudTimerRef.current = null
      setVolumeHudVisible(false)
    }, 1200)
  }, [])

  const emitProgress = (force = false) => {
    const video = videoRef.current
    if (!video) return
    const now = performance.now()
    if (!force && now - lastEmitRef.current < 4200) return
    lastEmitRef.current = now
    if (video.duration > 0 && Number.isFinite(video.duration)) {
      handlers.current.onProgress?.(video.currentTime, video.duration)
    }
  }

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    let cancelled = false
    let hls: Hls | null = null
    seededRef.current = false
    autoPlayPendingRef.current = autoPlayRef.current
    setStarted(false)
    setEnded(false)
    setError(false)
    setAutoPlayBlocked(false)
    setCurrent(0)
    setDuration(0)
    setBuffered(0)
    setPlaying(false)

    const applyFallback = () => {
      if (fallbackHref) {
        if (video.src === fallbackHref) {
          setError(true)
          return
        }
        setError(false)
        video.src = fallbackHref
        video.load()
      } else {
        setError(true)
      }
    }

    async function setup() {
      if (!video) return
      const isHls = /\.m3u8(\?|$)/i.test(src)
      if (!isHls) {
        video.src = src
        return
      }
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src
        return
      }
      try {
        const { default: HlsPlayer } = await import('hls.js')
        if (cancelled) return
        if (!HlsPlayer.isSupported()) {
          applyFallback()
          return
        }
        hls = new HlsPlayer({ enableWorker: true, maxBufferLength: 40 })
        hls.loadSource(src)
        hls.attachMedia(video)
        hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
          if (!data.fatal) return
          hls?.destroy()
          hls = null
          applyFallback()
        })
      } catch {
        if (!cancelled) applyFallback()
      }
    }

    void setup()

    return () => {
      cancelled = true
      hls?.destroy()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [src, fallbackHref, retryKey])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const onTime = () => {
      setCurrent(video.currentTime)
      if (video.buffered.length > 0) {
        setBuffered(video.buffered.end(video.buffered.length - 1))
      }
      emitProgress()
    }
    const onLoaded = () => {
      setDuration(video.duration || 0)
      if (!seededRef.current && startTime > 2 && video.duration) {
        seededRef.current = true
        video.currentTime = clamp(startTime, 0, Math.max(0, video.duration - 3))
        setCurrent(video.currentTime)
      }
      if (autoPlayPendingRef.current) {
        autoPlayPendingRef.current = false
        requestPlay()
      }
    }
    const onPlayEvent = () => {
      setPlaying(true)
      setStarted(true)
      setEnded(false)
      setAutoPlayBlocked(false)
      if (video.duration > 0) {
        handlers.current.onProgress?.(video.currentTime, video.duration)
      }
      handlers.current.onPlay?.()
    }
    const onPauseEvent = () => {
      setPlaying(false)
      emitProgress(true)
      handlers.current.onPause?.()
    }
    const onSeekEvent = () => {
      setCurrent(video.currentTime)
      handlers.current.onSeeked?.(video.currentTime)
    }
    const onWaiting = () => setWaiting(true)
    const onReady = () => setWaiting(false)
    const onEnd = () => {
      setPlaying(false)
      setEnded(true)
      handlers.current.onProgress?.(video.duration, video.duration)
      handlers.current.onEnded?.()
    }
    const onVolume = () => {
      setVolume(video.volume)
      setMuted(video.muted)
    }
    const onRate = () => setRate(video.playbackRate)
    const onError = () => {
      if (fallbackHref && video.src !== fallbackHref) {
        video.src = fallbackHref
        video.load()
        return
      }
      setError(true)
    }

    video.addEventListener('timeupdate', onTime)
    video.addEventListener('loadedmetadata', onLoaded)
    video.addEventListener('durationchange', onLoaded)
    video.addEventListener('play', onPlayEvent)
    video.addEventListener('pause', onPauseEvent)
    video.addEventListener('seeked', onSeekEvent)
    video.addEventListener('waiting', onWaiting)
    video.addEventListener('playing', onReady)
    video.addEventListener('canplay', onReady)
    video.addEventListener('ended', onEnd)
    video.addEventListener('volumechange', onVolume)
    video.addEventListener('ratechange', onRate)
    video.addEventListener('error', onError)
    return () => {
      video.removeEventListener('timeupdate', onTime)
      video.removeEventListener('loadedmetadata', onLoaded)
      video.removeEventListener('durationchange', onLoaded)
      video.removeEventListener('play', onPlayEvent)
      video.removeEventListener('pause', onPauseEvent)
      video.removeEventListener('seeked', onSeekEvent)
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('playing', onReady)
      video.removeEventListener('canplay', onReady)
      video.removeEventListener('ended', onEnd)
      video.removeEventListener('volumechange', onVolume)
      video.removeEventListener('ratechange', onRate)
      video.removeEventListener('error', onError)
    }
  }, [startTime, fallbackHref, requestPlay])

  // Progress can arrive after the media metadata (hard reload + auth bootstrap).
  // Apply the first non-zero resume value once, without resetting a video that
  // has already started.
  useEffect(() => {
    const video = videoRef.current
    if (!video || seededRef.current || startTime <= 2) return

    const seek = () => {
      if (seededRef.current || !Number.isFinite(video.duration) || video.duration <= 0) {
        return
      }
      seededRef.current = true
      video.currentTime = clamp(startTime, 0, Math.max(0, video.duration - 3))
      setCurrent(video.currentTime)
    }

    if (video.readyState >= 1) {
      seek()
      return
    }
    video.addEventListener('loadedmetadata', seek)
    return () => video.removeEventListener('loadedmetadata', seek)
  }, [startTime])

  useEffect(() => {
    setSelectedSubtitle((current) => {
      if (current && subtitles.some((track) => track.src === current)) return current
      return subtitles.find((track) => track.default)?.src ?? subtitles[0]?.src ?? null
    })
  }, [subtitles])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const apply = () => {
      const textTracks = video.textTracks
      for (let index = 0; index < textTracks.length; index += 1) {
        const track = textTracks[index]
        if (!track) continue
        const source = textSubtitles[index]?.src
        track.mode = source && source === selectedSubtitle ? 'showing' : 'disabled'
      }
    }

    apply()
    const timer = window.setTimeout(apply, 0)
    video.addEventListener('loadedmetadata', apply)
    return () => {
      window.clearTimeout(timer)
      video.removeEventListener('loadedmetadata', apply)
    }
  }, [selectedSubtitle, textSubtitles, src])

  useEffect(() => {
    const onFullscreen = () => {
      setIsFullscreen(document.fullscreenElement === wrapRef.current)
    }
    document.addEventListener('fullscreenchange', onFullscreen)
    return () => document.removeEventListener('fullscreenchange', onFullscreen)
  }, [])

  useEffect(() => {
    const resetRateBoost = () => {
      if (rateBoostTimerRef.current !== null) {
        window.clearTimeout(rateBoostTimerRef.current)
        rateBoostTimerRef.current = null
      }
      if (rateBoostPreviousRef.current !== null) {
        const previous = rateBoostPreviousRef.current
        rateBoostPreviousRef.current = null
        const currentVideo = videoRef.current
        if (currentVideo) currentVideo.playbackRate = previous
        setRateBoostActive(false)
      }
    }

    const isEditableTarget = (node: EventTarget | null) => {
      if (!(node instanceof HTMLElement)) return false
      if (node.isContentEditable) return true
      return Boolean(
        node.closest(
          'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"], [role="searchbox"]',
        ),
      )
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return
      const focused =
        pageShortcutsRef.current ||
        hoverRef.current ||
        wrapRef.current?.contains(document.activeElement) ||
        document.fullscreenElement === wrapRef.current
      if (!focused || event.metaKey || event.ctrlKey || event.altKey) return
      const video = videoRef.current
      if (!video) return
      if (event.code === 'Space' || event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (playbackLockedRef.current) return
        if (video.paused) void video.play().catch(() => undefined)
        else video.pause()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        if (playbackLockedRef.current || event.repeat) return
        if (rateBoostTimerRef.current !== null || rateBoostPreviousRef.current !== null) {
          return
        }
        rateBoostTimerRef.current = window.setTimeout(() => {
          rateBoostTimerRef.current = null
          const currentVideo = videoRef.current
          if (!currentVideo || playbackLockedRef.current) return
          rateBoostPreviousRef.current = currentVideo.playbackRate
          currentVideo.playbackRate = RATE_BOOST
          setRateBoostActive(true)
        }, RATE_BOOST_HOLD_MS)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        if (playbackLockedRef.current) return
        video.currentTime = clamp(video.currentTime - 5, 0, video.duration || 0)
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        const step = event.key === 'ArrowUp' ? 0.05 : -0.05
        const current = video.muted ? 0 : video.volume
        const next = clamp(current + step, 0, 1)
        video.volume = next
        video.muted = next === 0
        announceVolume(next, next === 0)
      } else if (event.key.toLowerCase() === 'm') {
        const nextMuted = !video.muted
        video.muted = nextMuted
        announceVolume(video.volume, nextMuted)
      } else if (event.key.toLowerCase() === 'f') {
        void toggleFullscreen()
      }
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowRight') return
      const timer = rateBoostTimerRef.current
      if (timer === null && rateBoostPreviousRef.current === null) return
      event.preventDefault()
      if (timer !== null) {
        window.clearTimeout(timer)
        rateBoostTimerRef.current = null
        if (!playbackLockedRef.current) {
          const video = videoRef.current
          if (video) {
            video.currentTime = clamp(video.currentTime + 5, 0, video.duration || 0)
          }
        }
        return
      }
      const previous = rateBoostPreviousRef.current
      if (previous === null) return
      rateBoostPreviousRef.current = null
      const video = videoRef.current
      if (video) video.playbackRate = previous
      setRateBoostActive(false)
    }

    const onVisibilityChange = () => {
      if (document.hidden) resetRateBoost()
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', resetRateBoost)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', resetRateBoost)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (volumeHudTimerRef.current !== null) {
        window.clearTimeout(volumeHudTimerRef.current)
        volumeHudTimerRef.current = null
      }
      resetRateBoost()
    }
    // toggleFullscreen 读取的都是 ref，不需要额外依赖。
  }, [announceVolume])

  useEffect(() => {
    const video = videoRef.current
    return () => {
      if (video && video.currentTime > 3) {
        handlers.current.onProgress?.(video.currentTime, video.duration)
      }
    }
  }, [])

  const clearHideTimer = useCallback(() => {
    if (hideControlsTimerRef.current !== null) {
      window.clearTimeout(hideControlsTimerRef.current)
      hideControlsTimerRef.current = null
    }
  }, [])

  const hideControls = useCallback(() => {
    if (keyboardFocusRef.current) return
    clearHideTimer()
    setControlsVisible(false)
    setSettingsOpen(false)
    setVolumeOpen(false)
  }, [clearHideTimer])

  const scheduleHide = useCallback(() => {
    clearHideTimer()
    if (seekingRef.current || keyboardFocusRef.current || holdControlsRef.current) return
    hideControlsTimerRef.current = window.setTimeout(() => {
      hideControlsTimerRef.current = null
      if (seekingRef.current || keyboardFocusRef.current || holdControlsRef.current) return
      pointerInsideRef.current = false
      setControlsVisible(false)
      setSettingsOpen(false)
      setVolumeOpen(false)
    }, POINTER_IDLE_MS)
  }, [clearHideTimer])

  const revealControls = useCallback(() => {
    setControlsVisible(true)
    scheduleHide()
  }, [scheduleHide])

  useEffect(() => {
    if (settingsOpen || volumeOpen || autoPlayBlocked) {
      if (autoPlayBlocked) wasAutoPlayBlockedRef.current = true
      clearHideTimer()
      setControlsVisible(true)
      return
    }
    if (wasAutoPlayBlockedRef.current) {
      wasAutoPlayBlockedRef.current = false
      if (pointerInsideRef.current) revealControls()
      else hideControls()
      return
    }
    if (pointerInsideRef.current && !keyboardFocusRef.current) {
      revealControls()
    }
  }, [autoPlayBlocked, clearHideTimer, hideControls, revealControls, settingsOpen, volumeOpen])

  useEffect(() => {
    const onPointerDownOutside = (event: PointerEvent) => {
      const wrap = wrapRef.current
      if (wrap && event.target instanceof Node && wrap.contains(event.target)) return
      pointerInsideRef.current = false
      hoverRef.current = false
      if (!seekingRef.current) hideControls()
    }
    document.addEventListener('pointerdown', onPointerDownOutside)
    return () => document.removeEventListener('pointerdown', onPointerDownOutside)
  }, [hideControls])

  useEffect(() => () => clearHideTimer(), [clearHideTimer])

  const togglePlay = () => {
    const video = videoRef.current
    if (!video) return
    if (playbackLockedRef.current) {
      // Guests still need one local gesture to satisfy autoplay policy. The
      // room sync layer immediately applies the host's authoritative state.
      if (video.paused) requestPlay()
      return
    }
    if (video.paused) {
      requestPlay()
    } else {
      video.pause()
    }
  }

  const toggleFullscreen = async () => {
    const wrap = wrapRef.current
    const video = videoRef.current
    if (!wrap) return
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else if (wrap.requestFullscreen) {
        await wrap.requestFullscreen()
      } else if (video && 'webkitEnterFullscreen' in video) {
        ;(video as HTMLVideoElement & { webkitEnterFullscreen: () => void }).webkitEnterFullscreen()
      }
    } catch {
      // 用户取消或浏览器限制时不处理。
    }
  }

  const togglePip = async () => {
    const video = videoRef.current
    if (!video || !document.pictureInPictureEnabled) return
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await video.requestPictureInPicture()
    } catch {
      // ignore
    }
  }

  useImperativeHandle(
    ref,
    () => ({
      play: requestPlay,
      pause: () => videoRef.current?.pause(),
      seek: (time: number) => {
        const video = videoRef.current
        if (!video) return
        video.currentTime = clamp(time, 0, video.duration || 0)
        setCurrent(video.currentTime)
      },
      getTime: () => videoRef.current?.currentTime ?? 0,
      isPaused: () => videoRef.current?.paused ?? true,
    }),
    [requestPlay],
  )

  const seekFromPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (playbackLockedRef.current) return
    const bar = barRef.current
    const video = videoRef.current
    if (!bar || !video || !video.duration) return
    const rect = bar.getBoundingClientRect()
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1)
    const time = ratio * video.duration
    video.currentTime = time
    setCurrent(time)
  }

  const finishSeeking = () => {
    seekingRef.current = false
    emitProgress(true)
    if (pointerInsideRef.current) revealControls()
    else hideControls()
  }

  const showControls = controlsVisible
  const hideCursor = !showControls && playing
  const playedPercent = duration ? (current / duration) * 100 : 0
  const bufferedPercent = duration ? (buffered / duration) * 100 : 0
  const volumePercent = muted ? 0 : Math.round(clamp(volume, 0, 1) * 100)
  const volumeStyle: VolumeRangeStyle = { '--volume-progress': `${volumePercent}%` }
  const volumeHudPercent = volumeHud.muted ? 0 : volumeHud.percent

  return (
    <div
      ref={wrapRef}
      className={cx(
        'player',
        hideCursor && 'is-idle',
        isFullscreen && 'is-fullscreen',
        playing && 'is-playing',
        playbackLocked && 'is-locked',
      )}
      onPointerMove={() => {
        pointerInsideRef.current = true
        hoverRef.current = true
        revealControls()
      }}
      onPointerDown={() => {
        pointerInsideRef.current = true
        hoverRef.current = true
        revealControls()
      }}
      onPointerEnter={() => {
        pointerInsideRef.current = true
        hoverRef.current = true
        revealControls()
      }}
      onPointerLeave={(event) => {
        hoverRef.current = false
        if (event.pointerType === 'touch') return
        pointerInsideRef.current = false
        if (!seekingRef.current) hideControls()
        else clearHideTimer()
      }}
      onFocusCapture={(event) => {
        const target = event.target
        if (target instanceof HTMLElement && target.matches(':focus-visible')) {
          keyboardFocusRef.current = true
          clearHideTimer()
          setControlsVisible(true)
        }
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        keyboardFocusRef.current = false
        if (pointerInsideRef.current) revealControls()
        else hideControls()
      }}
      onDoubleClick={() => void toggleFullscreen()}
    >
      <video
        ref={videoRef}
        className="player__video"
        playsInline
        preload="metadata"
        aria-label={title}
        onClick={togglePlay}
      >
        {textSubtitles.map((track, index) => (
          <track
            key={track.src}
            kind="subtitles"
            src={track.src}
            srcLang={track.language ?? track.lang ?? 'und'}
            label={track.label ?? `字幕 ${index + 1}`}
            default={track.default}
          />
        ))}
      </video>

      {pgsTrack && <PgsSubtitleLayer key={pgsTrack.src} videoRef={videoRef} track={pgsTrack} />}

      <DanmakuLayer
        items={danmaku}
        currentTime={current}
        playing={playing}
        enabled={danmakuEnabled && !ended && !error}
      />

      {syncBadge && (
        <div className={cx('player__top', !showControls && 'is-hidden')}>
          <div className="player__top-left">{syncBadge}</div>
        </div>
      )}

      <div className="player__hud">
        {rateBoostActive && (
          <div className="player__rate-boost" role="status" aria-live="polite">
            2x 倍速
          </div>
        )}
        <div
          className={cx('player__volume-hud', volumeHudVisible && 'is-visible')}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-label={volumeHudPercent === 0 ? '已静音，音量 0%' : `音量 ${volumeHudPercent}%`}
          aria-hidden={!volumeHudVisible}
        >
          {volumeHudPercent === 0 ? (
            <VolumeX size={18} />
          ) : volumeHudPercent <= 50 ? (
            <Volume1 size={18} />
          ) : (
            <Volume2 size={18} />
          )}
          <span>{volumeHudPercent}%</span>
        </div>
      </div>

      {showPoster && !started && !error && (
        <button type="button" className="player__poster-card" onClick={togglePlay}>
          <span className="player__poster-bg" style={{ backgroundImage: `url(${poster})` }} />
          <span className="player__poster-art" style={{ backgroundImage: `url(${poster})` }} />
          <span className="player__poster-play">
            <Play size={26} fill="currentColor" />
          </span>
          {startTime > 2 && !hideResumeHint && (
            <span className="player__poster-resume">从 {formatTime(startTime)} 继续播放</span>
          )}
          <span className="player__poster-text">
            <strong>{title}</strong>
            <small>{sourceLabel || '点击开始播放'}</small>
          </span>
        </button>
      )}

      {error && (
        <div className="player__error">
          <strong>片源暂时无法加载</strong>
          <span>检查网络连接，或切换备用片源重试。</span>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => setRetryKey((k) => k + 1)}
          >
            重新加载
          </button>
        </div>
      )}

      {waiting && !error && (
        <div className="player__loading">
          <Loader2 size={28} className="spin" />
          <span>缓冲中…</span>
        </div>
      )}

      {ended && (
        <div className="player__ended">
          <span className="eyebrow">Episode Complete</span>
          <h3>{title} · 播放完毕</h3>
          <p>休息一下，或者继续下一话。</p>
          <div className="player__ended-actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                const video = videoRef.current
                if (!video) return
                video.currentTime = 0
                setEnded(false)
                requestPlay()
              }}
            >
              <RotateCcw size={14} /> 重看本话
            </button>
            {onNext && (
              <button type="button" className="btn btn--primary btn--sm" onClick={onNext}>
                <SkipForward size={14} /> {nextLabel}
              </button>
            )}
          </div>
        </div>
      )}

      <div className={cx('player__controls', !showControls && 'is-hidden')}>
        {showControls &&
          !playbackLocked &&
          (!showPoster || started) &&
          !playing &&
          !waiting &&
          !ended &&
          !error && (
            <button
              type="button"
              className="player__resume-play"
              onClick={togglePlay}
              aria-label="播放"
            >
              <Play size={26} fill="currentColor" />
            </button>
          )}
        <div
          ref={barRef}
          className={cx('player__seek-wrap', playbackLocked && 'is-locked')}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            seekingRef.current = true
            clearHideTimer()
            setControlsVisible(true)
            seekFromPointer(event)
          }}
          onPointerMove={(event) => {
            const rect = barRef.current?.getBoundingClientRect()
            if (!rect) return
            const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1)
            setHoverTime(ratio * (duration || 0))
            if (seekingRef.current) seekFromPointer(event)
          }}
          onPointerUp={finishSeeking}
          onPointerCancel={finishSeeking}
          onPointerLeave={() => setHoverTime(null)}
        >
          <div className="player__seek-track">
            <span className="player__seek-buffer" style={{ width: `${bufferedPercent}%` }} />
            <span className="player__seek-played" style={{ width: `${playedPercent}%` }} />
            <span className="player__seek-thumb" style={{ left: `${playedPercent}%` }} />
          </div>
          {hoverTime !== null && duration > 0 && (
            <span
              className="player__seek-tooltip"
              style={{ left: `${clamp((hoverTime / duration) * 100, 0, 100)}%` }}
            >
              {formatTime(hoverTime)}
            </span>
          )}
        </div>

        <div className="player__control-row">
          <button
            type="button"
            className="player__btn player__btn--play"
            onClick={togglePlay}
            disabled={playbackLocked}
            aria-label={playing ? '暂停' : '播放'}
          >
            {playing ? (
              <Pause size={19} fill="currentColor" />
            ) : (
              <Play size={19} fill="currentColor" />
            )}
          </button>
          {onNext && (
            <button
              type="button"
              className="player__btn"
              onClick={onNext}
              title={nextLabel}
              aria-label={nextLabel}
            >
              <SkipForward size={18} />
            </button>
          )}

          <div className="player__time">
            <strong>{formatTime(current)}</strong>
            <span>/ {formatTime(duration)}</span>
          </div>

          <div className="player__spacer" />

          <div
            className={cx('player__volume', volumeOpen && 'is-open')}
            onPointerEnter={() => setVolumeOpen(true)}
            onPointerLeave={() => setVolumeOpen(false)}
            onFocusCapture={() => setVolumeOpen(true)}
            onBlurCapture={(event) => {
              const next = event.relatedTarget
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                setVolumeOpen(false)
              }
            }}
          >
            <button
              type="button"
              className="player__btn"
              onClick={() => {
                const video = videoRef.current
                if (video) video.muted = !video.muted
              }}
              aria-label={muted ? '取消静音' : '静音'}
            >
              {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
            <div className="player__volume-popover">
              <div className="player__volume-slider">
                <input
                  type="range"
                  className="player__volume-range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={muted ? 0 : volume}
                  aria-label="音量"
                  aria-orientation="vertical"
                  style={volumeStyle}
                  onChange={(event) => {
                    const video = videoRef.current
                    if (!video) return
                    const value = Number(event.target.value)
                    video.volume = value
                    video.muted = value === 0
                  }}
                />
              </div>
            </div>
          </div>

          {onToggleDanmaku && (
            <button
              type="button"
              className={cx('player__btn', !danmakuEnabled && 'is-off')}
              onClick={onToggleDanmaku}
              aria-label={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
              title={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
            >
              {danmakuEnabled ? <MessageSquare size={17} /> : <MessageSquareOff size={17} />}
            </button>
          )}

          <div className="player__settings">
            <button
              type="button"
              className={cx('player__btn', settingsOpen && 'is-active')}
              onClick={() => setSettingsOpen((value) => !value)}
              aria-label="播放设置"
            >
              <Settings size={17} />
            </button>
            {settingsOpen && (
              <div className="player__menu">
                <div className="player__menu-section">
                  <span className="player__menu-label">播放速度</span>
                  <div className="player__speeds">
                    {SPEEDS.map((speed) => (
                      <button
                        key={speed}
                        type="button"
                        className={cx(rate === speed && 'is-active')}
                        disabled={playbackLocked}
                        onClick={() => {
                          if (playbackLocked) return
                          const video = videoRef.current
                          if (video) video.playbackRate = speed
                          setSettingsOpen(false)
                        }}
                      >
                        {speed}x
                      </button>
                    ))}
                  </div>
                </div>
                <div className="player__menu-section player__menu-section--subtitles">
                  <span className="player__menu-label">字幕</span>
                  {subtitles.length > 0 ? (
                    <div className="player__subtitle-list">
                      <button
                        type="button"
                        className={cx(selectedSubtitle === null && 'is-active')}
                        onClick={() => setSelectedSubtitle(null)}
                        aria-pressed={selectedSubtitle === null}
                      >
                        关闭
                      </button>
                      {subtitles.map((track, index) => (
                        <button
                          key={track.src}
                          type="button"
                          className={cx(selectedSubtitle === track.src && 'is-active')}
                          onClick={() => setSelectedSubtitle(track.src)}
                          aria-pressed={selectedSubtitle === track.src}
                        >
                          {track.label ?? track.language ?? `字幕 ${index + 1}`}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="player__menu-empty">无可切换字幕轨</span>
                  )}
                </div>
                <div className="player__menu-row">
                  <span>分辨率</span>
                  <strong>{qualityLabel ?? '单档'}</strong>
                </div>
                <div className="player__menu-row">
                  <span>码率模式</span>
                  <strong>单档 HLS</strong>
                </div>
              </div>
            )}
          </div>

          {onToggleWide && (
            <button
              type="button"
              className={cx('player__btn player__wide', wide && 'is-active')}
              onClick={onToggleWide}
              aria-label={wide ? '退出宽屏' : '宽屏模式'}
              aria-pressed={wide}
              title={wide ? '退出宽屏' : '宽屏模式'}
            >
              {wide ? <PanelRightOpen size={17} /> : <PanelRightClose size={17} />}
            </button>
          )}

          <button
            type="button"
            className="player__btn player__pip"
            onClick={() => void togglePip()}
            aria-label="画中画"
            title="画中画"
          >
            <PictureInPicture2 size={17} />
          </button>

          <button
            type="button"
            className="player__btn"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
          >
            {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
          </button>
        </div>
      </div>
    </div>
  )
})
