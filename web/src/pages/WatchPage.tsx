import { useRef, useState } from 'react'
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
import { getAnime, isEpisodeAvailable } from '../data/anime'
import { FRIENDS, mockComments, mockDanmaku } from '../data/mock'
import { useLibrary } from '../context/LibraryContext'
import { useToast } from '../context/ToastContext'
import { VideoPlayer, type VideoPlayerHandle } from '../components/player/VideoPlayer'
import { Avatar } from '../components/Avatar'
import { DEMO_HLS, DEMO_MP4 } from '../lib/media'
import {
  cx,
  episodeLabel,
  formatDate,
  shortDate,
  weekdayLabel,
} from '../lib/format'

export function WatchPage() {
  const { slug, ep } = useParams()
  const anime = getAnime(slug)
  const episodeNumber = Number(ep)

  if (!anime) {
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

  return <WatchContent key={`${anime.slug}-${episodeNumber}`} anime={anime} episodeNumber={episodeNumber} />
}

function WatchContent({ anime, episodeNumber }: { anime: Anime; episodeNumber: number }) {
  const navigate = useNavigate()
  const { isFollowed, toggleFollow, saveProgress, progressFor, isEpisodeWatched } = useLibrary()
  const { toast } = useToast()
  const playerRef = useRef<VideoPlayerHandle>(null)
  const [danmakuEnabled, setDanmakuEnabled] = useState(true)
  const [extraDanmaku, setExtraDanmaku] = useState<DanmakuItem[]>([])
  const [danmakuText, setDanmakuText] = useState('')
  const [comment, setComment] = useState('')

  const episode = anime.episodes.find((item) => item.number === episodeNumber)
  const available = episode ? isEpisodeAvailable(anime, episode.number) : false
  const saved = progressFor(anime.slug, episodeNumber)
  const [initialStart] = useState(() => {
    if (!saved || !saved.duration) return 0
    return saved.seconds / saved.duration > 0.95 ? 0 : saved.seconds
  })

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

  const followed = isFollowed(anime.slug)
  const nextEpisode = anime.episodes.find(
    (item) => item.number === episode.number + 1 && item.number <= anime.airedEpisodes,
  )
  const danmaku = [...mockDanmaku, ...extraDanmaku]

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
    <div className="page watch-page">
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
          <VideoPlayer
            ref={playerRef}
            src={DEMO_HLS}
            fallbackSrc={DEMO_MP4}
            poster={anime.cover}
            title={`${anime.title} · ${episodeLabel(episode.number)}`}
            startTime={initialStart}
            danmaku={danmaku}
            danmakuEnabled={danmakuEnabled}
            onToggleDanmaku={() => setDanmakuEnabled((value) => !value)}
            onProgress={(seconds, duration) => saveProgress(anime.slug, episode.number, seconds, duration)}
            onSeeked={(time) => saveProgress(anime.slug, episode.number, time, 1440)}
            onNext={nextEpisode ? () => navigate(`/watch/${anime.slug}/${nextEpisode.number}`) : undefined}
            nextLabel={nextEpisode ? `下一话 · ${episodeLabel(nextEpisode.number)}` : undefined}
            sourceLabel="DEMO HLS · 1080P"
          />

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
                <span>{episode.duration / 60} 分钟</span>
                <span>·</span>
                <Link to={`/browse?genre=${encodeURIComponent(anime.genres[0] ?? '')}`}>
                  {anime.genres.slice(0, 2).join(' / ')}
                </Link>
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
                <Star size={13} fill="currentColor" /> {anime.rating.toFixed(1)}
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
              <div className="watch-info__hint">
                <Users size={12} /> 本话已有 {28 + episodeNumber * 3} 次观看
              </div>
            </div>
          </section>

          <section className="watch-comments panel">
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
                <i /> 2 个房间
              </span>
            </div>
            <h3>本话放映室</h3>
            <div className="watch-party-mini__bottom">
              <div className="avatar-stack">
                {FRIENDS.slice(0, 3).map((friend) => (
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
      </div>
    </div>
  )
}
