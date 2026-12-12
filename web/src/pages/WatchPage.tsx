import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Link2,
  Lock,
  MessageCircle,
  Play,
  Plus,
  Radio,
  Send,
  Share2,
  Star,
  ThumbsUp,
  Users,
} from 'lucide-react'
import type { Anime, DanmakuItem } from '../types'
import type { ApiPlaybackReady } from '../api/types'
import { ApiError } from '../api/client'
import { getAnime as fetchAnimeDetail } from '../api/catalog'
import { getPlaybackByAnimeEpisode } from '../api/playback'
import { saveProgress as saveProgressApi } from '../api/library'
import { useCatalog } from '../context/CatalogContext'
import { mapAnimeDetail } from '../data/apiCatalog'
import { animeMap, getAnime as getSeedAnime, isEpisodeAvailable } from '../data/anime'
import { FRIENDS, mockComments, mockDanmaku } from '../data/mock'
import { useAuth } from '../context/AuthContext'
import { useLibrary } from '../context/LibraryContext'
import { useToast } from '../context/ToastContext'
import { VideoPlayer, type VideoPlayerHandle } from '../components/player/VideoPlayer'
import { Avatar } from '../components/Avatar'
import { DEMO_HLS, DEMO_MP4 } from '../lib/media'
import { DEMO_MODE } from '../lib/runtime'
import {
  cx,
  episodeLabel,
  formatDate,
  formatMinutes,
  ratingLabel,
  shortDate,
  weekdayLabel,
} from '../lib/format'

export function WatchPage() {
  const { slug, ep } = useParams()
  const { items } = useCatalog()
  const fallback =
    items.find((item) => item.slug === slug) ?? (DEMO_MODE ? getSeedAnime(slug) : undefined)
  const [remote, setRemote] = useState<Anime | null>(null)
  const [wideMode, setWideMode] = useState(false)
  const [detailLoading, setDetailLoading] = useState(Boolean(slug))
  const anime = remote?.slug === slug ? remote : fallback
  const episodeNumber = Number(ep)

  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 880px)')
    const closeWide = () => {
      if (narrow.matches) setWideMode(false)
    }
    closeWide()
    narrow.addEventListener('change', closeWide)
    return () => narrow.removeEventListener('change', closeWide)
  }, [])

  useEffect(() => {
    setRemote(null)
    setDetailLoading(Boolean(slug))
    if (!slug) {
      setDetailLoading(false)
      return
    }
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8_000)
    fetchAnimeDetail(slug, controller.signal)
      .then((detail) => {
        if (active) setRemote(mapAnimeDetail(detail, DEMO_MODE ? animeMap : undefined))
      })
      .catch(() => {
        if (active) setRemote(null)
      })
      .finally(() => {
        window.clearTimeout(timer)
        if (active) setDetailLoading(false)
      })
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [slug])

  if (!anime) {
    if (detailLoading) {
      return (
        <div className="page">
          <div className="empty-state">
            <h3>正在加载番剧…</h3>
            <p>正在从目录读取分集信息。</p>
          </div>
        </div>
      )
    }
    return (
      <div className="page">
        <div className="empty-state">
          <h3>找不到这部番</h3>
          <p>可能已经被移出媒体库。</p>
          <Link to="/browse" className="btn btn--ghost btn--sm">
            去番剧库看看
          </Link>
        </div>
      </div>
    )
  }

  return (
    <WatchContent
      key={`${anime.slug}-${episodeNumber}`}
      anime={anime}
      episodeNumber={episodeNumber}
      wideMode={wideMode}
      onToggleWide={() => setWideMode((value) => !value)}
    />
  )
}

function WatchContent({
  anime,
  episodeNumber,
  wideMode,
  onToggleWide,
}: {
  anime: Anime
  episodeNumber: number
  wideMode: boolean
  onToggleWide: () => void
}) {
  const navigate = useNavigate()
  const { isFollowed, toggleFollow, saveProgress, progressFor, isEpisodeWatched } = useLibrary()
  const { user, status, refresh } = useAuth()
  const { toast } = useToast()
  const playerRef = useRef<VideoPlayerHandle>(null)
  const [danmakuEnabled, setDanmakuEnabled] = useState(true)
  const [extraDanmaku, setExtraDanmaku] = useState<DanmakuItem[]>([])
  const [danmakuText, setDanmakuText] = useState('')
  const [comment, setComment] = useState('')
  const [playback, setPlayback] = useState<ApiPlaybackReady | null>(null)
  const [playbackAttempt, setPlaybackAttempt] = useState(0)
  const [mediaState, setMediaState] = useState<
    'demo' | 'loading' | 'api' | 'processing' | 'failed' | 'unavailable' | 'auth'
  >(DEMO_MODE ? 'demo' : 'loading')
  const lastApiSave = useRef(0)
  const userId = user?.id
  const episode = Number.isFinite(episodeNumber)
    ? anime.episodes.find((item) => item.number === episodeNumber)
    : undefined
  const available = episode ? isEpisodeAvailable(anime, episode.number) : false

  useEffect(() => {
    setPlayback(null)
    if (!episode || !available) {
      setMediaState(DEMO_MODE ? 'demo' : 'unavailable')
      return
    }
    if (status === 'loading') {
      setMediaState('loading')
      return
    }
    if (!userId) {
      setMediaState(DEMO_MODE ? 'demo' : 'auth')
      return
    }
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8_000)
    setMediaState('loading')
    getPlaybackByAnimeEpisode(anime.slug, episodeNumber, controller.signal)
      .then((result) => {
        if (!active) return
        if (result.ready && (result.hlsUrl || result.directUrl)) {
          setPlayback(result)
          setMediaState('api')
          return
        }
        setPlayback(null)
        setMediaState(result.ready ? 'unavailable' : result.reason)
      })
      .catch((error) => {
        if (!active) return
        setPlayback(null)
        setMediaState('unavailable')
        if (error instanceof ApiError && error.status === 401) void refresh()
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [anime.slug, episodeNumber, userId, status, refresh, available, playbackAttempt])

  const saved = progressFor(anime.slug, episodeNumber)
  const [initialStart, setInitialStart] = useState(0)
  const resumeApplied = useRef(false)

  useEffect(() => {
    if (resumeApplied.current || !saved || saved.duration <= 0) return
    const start = saved.seconds / saved.duration >= 0.95 ? 0 : saved.seconds
    // Do not yank a video that has already started while progress loads.
    if ((playerRef.current?.getTime() ?? 0) > 2) {
      resumeApplied.current = true
      return
    }
    resumeApplied.current = true
    setInitialStart(start)
  }, [saved])

  if (!episode || !available) {
    return (
      <div className="page">
        <Link to={`/anime/${anime.slug}`} className="back-link">
          <ArrowLeft size={14} /> 返回作品详情
        </Link>
        <div className="locked-state panel">
          <span className="locked-state__icon">
            <Lock size={24} />
          </span>
          <span className="eyebrow">Not aired yet</span>
          <h3>这一话还没有播出</h3>
          <p>
            《{anime.title}》目前更新至第 {anime.airedEpisodes} 话，
            {episode ? `第 ${episodeNumber} 话将在 ${formatDate(episode.airDate)} 与大家见面。` : '请稍后再来。'}
          </p>
          <div className="locked-state__actions">
            <Link to={`/watch/${anime.slug}/${anime.airedEpisodes}`} className="btn btn--primary btn--sm">
              去看最新一话
            </Link>
            <Link to={`/anime/${anime.slug}`} className="btn btn--ghost btn--sm">
              返回章节列表
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const apiSource = playback?.hlsUrl ?? playback?.directUrl
  const usingApi = Boolean(apiSource)
  const demoSource = DEMO_MODE ? DEMO_HLS : undefined
  const src = apiSource ?? demoSource
  const fallbackSrc = usingApi
    ? playback?.hlsUrl && playback.directUrl
      ? playback.directUrl
      : undefined
    : DEMO_MODE
      ? DEMO_MP4
      : undefined
  const apiDuration = playback?.durationSec ?? episode.duration
  const sourceKind = playback?.hlsUrl
    ? playback.directUrl
      ? 'HLS/直连'
      : 'HLS'
    : '直连'
  const sourceLabel = usingApi
    ? `API ${sourceKind}${playback?.mediaSource.height ? ` · ${playback.mediaSource.height}P` : ''}`
    : DEMO_MODE
      ? 'DEMO · 1080P'
      : '等待片源'
  const qualityLabel = playback?.mediaSource.height
    ? `${playback.mediaSource.height}P`
    : usingApi
      ? sourceKind
      : DEMO_MODE
        ? '1080P'
        : '—'

  const syncApiProgress = (
    seconds: number,
    duration: number,
    completed = false,
    force = false,
  ) => {
    if (!playback || !user) return
    if (!completed && seconds < 3) return
    if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) return
    const now = Date.now()
    if (!force && now - lastApiSave.current < 15_000) return
    lastApiSave.current = now
    const safeDuration = Math.max(1, Math.min(86_400, Math.round(duration)))
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8_000)
    void saveProgressApi(
      playback.episode.id,
      {
        positionSec: Math.max(0, Math.min(safeDuration, Math.round(seconds))),
        durationSec: safeDuration,
        completed,
        clientUpdatedAt: new Date().toISOString(),
      },
      controller.signal,
    )
      .catch((error) => {
        if (error instanceof ApiError && error.status === 401) void refresh()
      })
      .finally(() => window.clearTimeout(timer))
  }

  const followed = isFollowed(anime.slug)
  const nextEpisode = anime.episodes.find(
    (item) => item.number === episode.number + 1 && item.number <= anime.airedEpisodes,
  )
  const danmaku = DEMO_MODE ? [...mockDanmaku, ...extraDanmaku] : []

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      toast('剧集链接已复制')
    } catch {
      toast('复制失败，请手动复制地址栏', 'info')
    }
  }

  const sendDanmaku = () => {
    const text = danmakuText.trim()
    if (!text) return
    const time = playerRef.current?.getTime() ?? initialStart
    setExtraDanmaku((prev) => [
      ...prev,
      {
        id: Date.now(),
        time,
        text,
        color: '#ff9ec7',
        lane: (prev.length + 4) % 8,
      },
    ])
    setDanmakuText('')
    toast('弹幕已发送')
  }

  return (
    <div className={cx('page', 'watch-page', wideMode && 'is-wide')}>
      <div className="watch-topbar">
        <Link to={`/anime/${anime.slug}`} className="back-link">
          <ArrowLeft size={14} /> {anime.title}
        </Link>
        <div className="watch-topbar__right">
          <span className="watch-topbar__tag">
            <span className="watch-topbar__dot" /> 正在观看 {episodeLabel(episode.number)}
          </span>
          <span className="watch-topbar__date">{weekdayLabel(anime.weekday)}更新</span>
        </div>
      </div>

      <div className="watch-layout">
        <main className="watch-main">
          {DEMO_MODE && user && mediaState !== 'demo' && mediaState !== 'api' && (
            <p className="media-notice" role="status">
              {mediaState === 'loading'
                ? '正在读取后端片源…'
                : mediaState === 'processing'
                  ? '后端正在转码这一集，当前播放演示片源。'
                  : mediaState === 'failed'
                    ? '后端媒体处理失败，当前播放演示片源。'
                    : '无法读取后端片源，当前播放演示片源。'}
            </p>
          )}
          {src ? (
            <VideoPlayer
              ref={playerRef}
              src={src}
              fallbackSrc={fallbackSrc}
              poster={anime.cover}
              title={`${anime.title} · ${episodeLabel(episode.number)}`}
              startTime={initialStart}
              danmaku={danmaku}
              danmakuEnabled={danmakuEnabled}
              onToggleDanmaku={DEMO_MODE ? () => setDanmakuEnabled((value) => !value) : undefined}
              subtitles={playback?.subtitles ?? []}
              onProgress={(seconds, duration) => {
                saveProgress(anime.slug, episode.number, seconds, duration)
                syncApiProgress(seconds, duration)
              }}
              onPause={() => syncApiProgress(playerRef.current?.getTime() ?? 0, apiDuration, false, true)}
              onSeeked={(time) => {
                saveProgress(anime.slug, episode.number, time, apiDuration)
                syncApiProgress(time, apiDuration, false, true)
              }}
              onEnded={() => {
                saveProgress(anime.slug, episode.number, apiDuration, apiDuration)
                syncApiProgress(apiDuration, apiDuration, true, true)
              }}
              onNext={nextEpisode ? () => navigate(`/watch/${anime.slug}/${nextEpisode.number}`) : undefined}
              nextLabel={nextEpisode ? `下一话 · ${episodeLabel(nextEpisode.number)}` : undefined}
              sourceLabel={sourceLabel}
              qualityLabel={qualityLabel}
              wide={wideMode}
              onToggleWide={onToggleWide}
            />
          ) : (
            <WatchSourceGate
              state={mediaState}
              loginHref={`/login?from=${encodeURIComponent(`/watch/${anime.slug}/${episode.number}`)}`}
              onRetry={() => setPlaybackAttempt((value) => value + 1)}
            />
          )}

          {DEMO_MODE && (
            <div className="danmaku-bar">
              <span className="danmaku-bar__label">
                <MessageCircle size={13} />
                弹幕
              </span>
              <input
                value={danmakuText}
                maxLength={60}
                placeholder="发一条弹幕…"
                onChange={(event) => setDanmakuText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') sendDanmaku()
                }}
                aria-label="发送弹幕"
              />
              <button type="button" className="danmaku-bar__send" onClick={sendDanmaku} disabled={!danmakuText.trim()}>
                <Send size={13} />
                发送
              </button>
            </div>
          )}

          <div className="watch-head">
            <div className="watch-head__main">
              <div className="watch-head__eyebrow">
                <span>{episodeLabel(episode.number)}</span>
                <span className="watch-head__slash">/</span>
                <span>{anime.title}</span>
                {isEpisodeWatched(anime.slug, episode.number) && (
                  <span className="watch-head__watched">
                    <Check size={10} /> 已看
                  </span>
                )}
              </div>
              <h1>{episode.title}</h1>
              <p className="watch-head__jp">{episode.titleJa}</p>
              <div className="watch-head__meta">
                <span>{formatDate(episode.airDate)}</span>
                <span>·</span>
                <span>{formatMinutes(episode.duration)}</span>
                <span>·</span>
                {anime.genres[0] && (
                  <Link to={`/browse?q=${encodeURIComponent(anime.genres[0])}`}>
                    {anime.genres.slice(0, 2).join(' / ')}
                  </Link>
                )}
              </div>
            </div>
            <div className="watch-head__actions">
              <button
                type="button"
                className={cx('btn', followed ? 'btn--soft' : 'btn--dark', 'btn--sm')}
                onClick={() => {
                  const next = toggleFollow(anime.slug)
                  toast(next ? `已将《${anime.title}》加入追番` : `已取消追番《${anime.title}》`)
                }}
              >
                {followed ? <Check size={13} /> : <Plus size={13} />}
                {followed ? '已追番' : '追番'}
              </button>
              <Link
                to={`/rooms?create=${anime.slug}&ep=${episode.number}`}
                className="btn btn--ghost btn--sm"
              >
                <Radio size={13} /> 一起看
              </Link>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copyLink()}>
                <Share2 size={13} /> 分享
              </button>
            </div>
          </div>

          <section className="watch-info panel">
            <div className="watch-info__stat">
              <span className="watch-info__score">
                <Star size={13} fill="currentColor" /> {ratingLabel(anime.rating)}
              </span>
              <div>
                <strong>{anime.title}</strong>
                <span>
                  {anime.studio} · {anime.year} · {anime.source}
                </span>
              </div>
              <Link to={`/anime/${anime.slug}`} className="watch-info__detail">
                查看作品详情 <ChevronRight size={12} />
              </Link>
            </div>
            <p className="watch-info__text">{anime.synopsis}</p>
            <div className="watch-info__bottom">
              <div className="watch-info__tags">
                {anime.genres.map((genre) => (
                  <span key={genre} className="tag">
                    {genre}
                  </span>
                ))}
              </div>
              {DEMO_MODE && (
                <div className="watch-info__hint">
                  <Users size={12} /> 本话已有 {28 + episodeNumber * 3} 次观看
                </div>
              )}
            </div>
          </section>

        </main>

        <aside className="watch-aside">
          <div className="watch-eps panel">
            <div className="watch-eps__head">
              <div>
                <span className="eyebrow">Episodes</span>
                <h3>选集</h3>
              </div>
              <span>
                {anime.airedEpisodes} / {anime.totalEpisodes} 话
              </span>
            </div>
            <div className="watch-eps__list">
              {anime.episodes.map((item) => {
                const canPlay = isEpisodeAvailable(anime, item.number)
                const active = item.number === episode.number
                const watched = isEpisodeWatched(anime.slug, item.number)
                if (!canPlay) {
                  return (
                    <div key={item.number} className="watch-ep is-locked">
                      <span className="watch-ep__num">{String(item.number).padStart(2, '0')}</span>
                      <span className="watch-ep__body">
                        <strong>未播出</strong>
                        <small>{shortDate(item.airDate)}</small>
                      </span>
                      <Lock size={11} />
                    </div>
                  )
                }
                return (
                  <Link
                    key={item.number}
                    to={`/watch/${anime.slug}/${item.number}`}
                    className={cx('watch-ep', active && 'is-active', watched && 'is-watched')}
                  >
                    <span className="watch-ep__num">
                      {String(item.number).padStart(2, '0')}
                    </span>
                    <span className="watch-ep__body">
                      <strong>{item.title}</strong>
                      <small>{shortDate(item.airDate)}</small>
                    </span>
                    {active ? (
                      <span className="watch-ep__playing">
                        <span /> <span /> <span />
                      </span>
                    ) : watched ? (
                      <Check size={12} />
                    ) : (
                      <Play size={11} />
                    )}
                  </Link>
                )
              })}
            </div>
          </div>

          <div className="watch-party-mini">
            <div className="watch-party-mini__top">
              <span className="eyebrow">Watch together</span>
              <span className="watch-party-mini__live">
                <i /> {DEMO_MODE ? '2 个房间' : '实时同步'}
              </span>
            </div>
            <h3>本话放映室</h3>
            <div className="watch-party-mini__bottom">
              <div className="avatar-stack">
                {DEMO_MODE &&
                  FRIENDS.slice(0, 3).map((friend) => (
                    <Avatar key={friend.name} name={friend.name} color={friend.color} size="sm" />
                  ))}
              </div>
              <Link to={`/rooms?create=${anime.slug}&ep=${episode.number}`} className="btn btn--primary btn--sm">
                <Radio size={13} /> 创建放映室
              </Link>
            </div>
            <button type="button" className="watch-party-mini__copy" onClick={() => void copyLink()}>
              <Link2 size={11} /> 复制本话链接
            </button>
          </div>

          <div className="watch-tip">
            <span className="watch-tip__key">Space</span> 播放 / 暂停
            <span className="watch-tip__key">← →</span> 快退 / 快进
            <span className="watch-tip__key">F</span> 全屏
          </div>
        </aside>
        {DEMO_MODE && (
          <section className="watch-comments panel" role="region" aria-label="本话讨论">
            <div className="comments__head">
              <div>
                <div className="section-head__eyebrow">Comments</div>
                <h2>本话讨论</h2>
              </div>
              <span>{mockComments.length} 条</span>
            </div>
            <div className="comment-form">
              <Avatar name="阿屿" color="#ff7aa8" size="sm" />
              <input
                value={comment}
                placeholder="写下你对这一话的想法…"
                onChange={(event) => setComment(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && comment.trim()) {
                    setComment('')
                    toast('评论已发布（演示）')
                  }
                }}
              />
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={!comment.trim()}
                onClick={() => {
                  setComment('')
                  toast('评论已发布（演示）')
                }}
              >
                发布
              </button>
            </div>
            <div className="comment-list">
              {mockComments.slice(0, 2).map((item) => (
                <article key={item.id} className="comment">
                  <Avatar name={item.author} color={item.color} size="sm" />
                  <div className="comment__body">
                    <div className="comment__top">
                      <strong>{item.author}</strong>
                      <span>{item.time}</span>
                    </div>
                    <p>{item.text}</p>
                    <button type="button" className="comment__like" onClick={() => toast('已点赞（演示）')}>
                      <ThumbsUp size={11} /> {item.likes}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

type SourceGateState =
  | 'demo'
  | 'loading'
  | 'api'
  | 'processing'
  | 'failed'
  | 'unavailable'
  | 'auth'

function WatchSourceGate({
  state,
  loginHref,
  onRetry,
}: {
  state: SourceGateState
  loginHref: string
  onRetry: () => void
}) {
  const auth = state === 'auth'
  const loading = state === 'loading'
  const title = auth
    ? '登录后观看'
    : loading
      ? '正在读取片源'
      : state === 'processing'
        ? '这一集正在处理'
        : state === 'failed'
          ? '媒体处理失败'
          : '暂无可播放片源'
  const body = auth
    ? '片源接口需要账号会话。登录后会读取这一集的真实媒体源，不再播放示例视频。'
    : loading
      ? '正在向后端查询这一集的媒体状态。'
      : state === 'processing'
        ? 'Worker 还在下载、识别或转码。完成后再回来刷新即可。'
        : state === 'failed'
          ? '可以到入库管理查看任务错误并重试，然后再回来检查。'
          : '这一集还没有生成可播放的媒体源。'

  return (
    <div className="player-gate panel" role="status">
      <span className="player-gate__icon">{auth ? <Lock size={24} /> : <Play size={24} />}</span>
      <span className="eyebrow">
        {auth ? 'Sign in required' : loading ? 'Loading source' : 'Media source'}
      </span>
      <h3>{title}</h3>
      <p>{body}</p>
      <div className="player-gate__actions">
        {auth ? (
          <Link to={loginHref} className="btn btn--primary btn--sm">
            去登录
          </Link>
        ) : loading ? null : (
          <button type="button" className="btn btn--primary btn--sm" onClick={onRetry}>
            重新检查
          </button>
        )}
      </div>
    </div>
  )
}
