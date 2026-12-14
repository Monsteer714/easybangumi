import { useEffect, useState, type CSSProperties } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  BookMarked,
  CalendarDays,
  Check,
  ChevronDown,
  Clock3,
  MessageCircle,
  Play,
  Plus,
  Radio,
  Share2,
  Star,
  ThumbsUp,
  Tv,
  Users,
} from 'lucide-react'
import type { Anime, LibraryStatus } from '../types'
import { getAnime as fetchAnimeDetail } from '../api/catalog'
import { useCatalog } from '../context/CatalogContext'
import { mapAnimeDetail } from '../data/apiCatalog'
import { animeMap, getAnime as getSeedAnime, isEpisodeAvailable, relatedAnime } from '../data/anime'
import { mockComments } from '../data/mock'
import { DEMO_MODE } from '../lib/runtime'
import { useLibrary } from '../context/LibraryContext'
import { useToast } from '../context/ToastContext'
import { Avatar } from '../components/Avatar'
import { Footer } from '../components/Footer'
import {
  cx,
  episodeLabel,
  formatDate,
  formatRemaining,
  percent,
  ratingLabel,
  seasonLabel,
  shortDate,
  weekdayLabel,
} from '../lib/format'

export function AnimePage() {
  const { slug } = useParams()
  const { items } = useCatalog()
  const fallback =
    items.find((item) => item.slug === slug) ?? (DEMO_MODE ? getSeedAnime(slug) : undefined)
  const [remote, setRemote] = useState<Anime | null>(null)
  const anime = remote?.slug === slug ? remote : fallback
  const usingApi = remote?.slug === slug
  const navigate = useNavigate()
  const { isFollowed, toggleFollow, latestProgress, isEpisodeWatched, entryFor, setStatus } =
    useLibrary()
  const { toast } = useToast()
  const [expanded, setExpanded] = useState(false)
  const [comment, setComment] = useState('')

  useEffect(() => {
    if (!slug) return
    let active = true
    fetchAnimeDetail(slug)
      .then((detail) => {
        if (active) setRemote(mapAnimeDetail(detail, DEMO_MODE ? animeMap : undefined))
      })
      .catch(() => {
        if (active) setRemote(null)
      })
    return () => {
      active = false
    }
  }, [slug])

  if (!anime) {
    return (
      <div className="page">
        <div className="empty-state">
          <h3>番剧不存在</h3>
          <p>它可能还没有被刮削入库，或者链接写错了。</p>
          <Link to="/browse" className="btn btn--ghost btn--sm">
            回到番剧库
          </Link>
        </div>
      </div>
    )
  }

  const followed = isFollowed(anime.slug)
  const entry = entryFor(anime.slug)
  const progress = latestProgress(anime.slug)
  const resumeEpisode = progress && progress.episode <= anime.airedEpisodes ? progress.episode : 1
  const primaryEpisode = progress
    ? resumeEpisode
    : anime.status === 'airing'
      ? Math.max(1, anime.airedEpisodes)
      : 1
  const related = relatedAnime(anime, 3, items)
  const watchedCount = progress
    ? Math.min(anime.totalEpisodes, Math.max(progress.episode - 1, 0))
    : 0
  const progressRatio = percent(watchedCount, anime.totalEpisodes)

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      toast('作品链接已复制')
    } catch {
      toast('复制失败，请手动复制地址栏', 'info')
    }
  }

  return (
    <div className="page detail-page">
      <Link to="/browse" className="back-link">
        <ArrowLeft size={14} /> 番剧库
      </Link>

      <section
        className="detail-hero"
        style={
          {
            '--detail-a': anime.accent[0],
            '--detail-b': anime.accent[1],
          } as CSSProperties
        }
      >
        <div
          className="detail-hero__bg"
          style={{ backgroundImage: `url(${anime.cover})` }}
          aria-hidden="true"
        />
        <div className="detail-hero__shade" />
        <div className="detail-hero__grid">
          <div className="detail-poster">
            <img src={anime.cover} alt={anime.title} />
            <span className={cx('detail-poster__status', anime.status === 'airing' && 'is-live')}>
              {anime.status === 'airing'
                ? `连载至 ${anime.airedEpisodes} 话`
                : `全 ${anime.totalEpisodes} 话`}
            </span>
          </div>

          <div className="detail-info">
            <div className="detail-info__top">
              <span className="detail-source">{anime.source}</span>
              <span className={cx('data-source', usingApi && 'is-api')}>
                {usingApi ? 'API 数据' : DEMO_MODE ? '演示数据' : '详情不可用'}
              </span>
              <span className="detail-year">{seasonLabel(anime.season, anime.year)}</span>
              <span className="detail-platform">
                <Tv size={11} /> TV
              </span>
              {anime.note && <span className="detail-note">{anime.note}</span>}
            </div>

            <h1 className="detail-title">{anime.title}</h1>
            <p className="detail-jp">{anime.titleJa}</p>
            {anime.titleRomaji && <p className="detail-romaji">{anime.titleRomaji}</p>}

            <div className="detail-score-row">
              <span className="detail-score">
                <Star size={15} fill="currentColor" />
                <strong>{ratingLabel(anime.rating)}</strong>
                <small>Bangumi</small>
              </span>
              <span className="detail-divider" />
              <span className="detail-rank">
                {anime.rank ? `全站 #${anime.rank}` : '新番上榜中'}
                <small>{anime.votes} 人评分</small>
              </span>
              {anime.popularity > 0 && (
                <>
                  <span className="detail-divider" />
                  <span className="detail-collect">
                    <Users size={13} /> {anime.popularity.toLocaleString()} 人在追
                  </span>
                </>
              )}
            </div>

            <div className="detail-tags">
              {anime.genres.map((genre) => (
                <Link key={genre} to={`/browse?q=${encodeURIComponent(genre)}`} className="tag">
                  {genre}
                </Link>
              ))}
              <span className="tag">{anime.studio}</span>
            </div>

            <p className={cx('detail-synopsis', expanded && 'is-expanded')}>{anime.synopsis}</p>
            <button
              type="button"
              className="detail-expand"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起简介' : '展开简介'}
              <ChevronDown size={13} className={cx(expanded && 'is-flipped')} />
            </button>

            <div className="detail-actions">
              <Link to={`/watch/${anime.slug}/${primaryEpisode}`} className="btn btn--primary">
                <Play size={16} fill="currentColor" />
                {progress
                  ? `继续观看 ${episodeLabel(resumeEpisode)}`
                  : anime.status === 'airing'
                    ? `观看最新 ${episodeLabel(primaryEpisode)}`
                    : '从第 1 话开始'}
              </Link>
              <button
                type="button"
                className={cx('btn', followed ? 'btn--soft' : 'btn--ghost')}
                onClick={() => {
                  const next = toggleFollow(anime.slug)
                  toast(next ? `已将《${anime.title}》加入追番` : `已取消追番《${anime.title}》`)
                }}
              >
                {followed ? <Check size={15} /> : <Plus size={15} />}
                {followed ? '已追番' : '追番'}
              </button>
              {followed && (
                <label className="status-picker">
                  <BookMarked size={14} />
                  <select
                    value={entry?.status ?? 'watching'}
                    aria-label="追番状态"
                    onChange={(event) => {
                      setStatus(anime.slug, event.target.value as LibraryStatus)
                      toast(`状态已改为「${event.target.selectedOptions[0]?.text ?? ''}」`)
                    }}
                  >
                    <option value="watching">在看</option>
                    <option value="wish">想看</option>
                    <option value="done">看过</option>
                  </select>
                  <ChevronDown size={12} />
                </label>
              )}
              <Link
                to={`/rooms?create=${anime.slug}&ep=${primaryEpisode}`}
                className="btn btn--ghost"
              >
                <Radio size={15} /> 一起看
              </Link>
            </div>

            <div className="detail-meta-grid">
              <div>
                <span>放送开始</span>
                <strong>{formatDate(anime.date)}</strong>
              </div>
              <div>
                <span>放送星期</span>
                <strong>{weekdayLabel(anime.weekday)}</strong>
              </div>
              <div>
                <span>话数</span>
                <strong>
                  {anime.airedEpisodes} / {anime.totalEpisodes} 话
                </strong>
              </div>
              <div>
                <span>动画制作</span>
                <strong>{anime.studio}</strong>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="detail-body">
        <div className="detail-main">
          <section className="episode-panel panel">
            <div className="episode-panel__head">
              <div>
                <div className="section-head__eyebrow">Episodes</div>
                <h2>章节列表</h2>
              </div>
              <div className="episode-panel__meta">
                <span>
                  <CalendarDays size={12} /> {weekdayLabel(anime.weekday)}更新
                </span>
                <span>
                  <Clock3 size={12} /> 约 {anime.duration} 分钟 / 话
                </span>
              </div>
            </div>

            {progress && (
              <div className="episode-progress">
                <div className="episode-progress__bar">
                  <span style={{ width: `${progressRatio}%` }} />
                </div>
                <span>
                  已看 {watchedCount} / {anime.totalEpisodes} 话
                </span>
                <Link to={`/watch/${anime.slug}/${resumeEpisode}`}>
                  继续 {episodeLabel(resumeEpisode)} →
                </Link>
              </div>
            )}

            <div className="episode-grid">
              {anime.episodes.map((episode) => {
                const available = isEpisodeAvailable(anime, episode.number)
                const watched = isEpisodeWatched(anime.slug, episode.number)
                const isCurrent = progress?.episode === episode.number
                const isLatest = available && episode.number === anime.airedEpisodes
                return available ? (
                  <Link
                    key={episode.number}
                    to={`/watch/${anime.slug}/${episode.number}`}
                    className={cx(
                      'episode-tile',
                      watched && 'is-watched',
                      isCurrent && 'is-current',
                    )}
                  >
                    <span className="episode-tile__num">
                      {String(episode.number).padStart(2, '0')}
                      {watched && (
                        <span className="episode-tile__check">
                          <Check size={9} />
                        </span>
                      )}
                    </span>
                    <span className="episode-tile__title">{episode.title}</span>
                    <span className="episode-tile__date">{shortDate(episode.airDate)}</span>
                    {isLatest && <span className="episode-tile__latest">最新</span>}
                  </Link>
                ) : (
                  <div key={episode.number} className="episode-tile is-locked">
                    <span className="episode-tile__num">
                      {String(episode.number).padStart(2, '0')}
                    </span>
                    <span className="episode-tile__title">未播出</span>
                    <span className="episode-tile__date">{shortDate(episode.airDate)}</span>
                  </div>
                )
              })}
            </div>
          </section>

          {DEMO_MODE && (
            <section className="comments panel">
              <div className="comments__head">
                <div>
                  <div className="section-head__eyebrow">Discussion</div>
                  <h2>大家的吐槽</h2>
                </div>
                <span>{mockComments.length} 条讨论</span>
              </div>

              <div className="comment-form">
                <Avatar name="阿屿" color="#ff7aa8" size="sm" />
                <input
                  value={comment}
                  placeholder="说点什么吧，剧透记得折叠…"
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
                {mockComments.map((item) => (
                  <article key={item.id} className="comment">
                    <Avatar name={item.author} color={item.color} size="sm" />
                    <div className="comment__body">
                      <div className="comment__top">
                        <strong>{item.author}</strong>
                        <span>{item.time}</span>
                      </div>
                      <p>{item.text}</p>
                      <button
                        type="button"
                        className="comment__like"
                        onClick={() => toast('已点赞（演示）')}
                      >
                        <ThumbsUp size={11} /> {item.likes}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>

        <aside className="detail-aside">
          <div className="aside-card">
            <div className="aside-card__head">
              <span>我的追番</span>
              <span className="aside-card__badge">
                {followed
                  ? { watching: '在看', wish: '想看', done: '看过' }[entry?.status ?? 'watching']
                  : '未追番'}
              </span>
            </div>
            {progress ? (
              <>
                <div className="aside-progress">
                  <div className="aside-progress__ring">
                    <span>{Math.round(progressRatio)}%</span>
                  </div>
                  <div>
                    <strong>{episodeLabel(progress.episode)}</strong>
                    <p>{formatRemaining(progress.seconds, progress.duration)}</p>
                  </div>
                </div>
                <Link
                  to={`/watch/${anime.slug}/${progress.episode}`}
                  className="btn btn--soft btn--sm aside-card__btn"
                >
                  <Play size={13} fill="currentColor" /> 继续观看
                </Link>
              </>
            ) : (
              <p className="aside-empty">还没有观看记录，从第一话开始吧。</p>
            )}
            <div className="aside-stats">
              <div>
                <span>话数</span>
                <strong>{anime.totalEpisodes}</strong>
              </div>
              <div>
                <span>评分</span>
                <strong>{ratingLabel(anime.rating)}</strong>
              </div>
              <div>
                <span>排名</span>
                <strong>{anime.rank ? `#${anime.rank}` : '—'}</strong>
              </div>
            </div>
          </div>

          <div className="aside-card">
            <div className="aside-card__head">
              <span>作品信息</span>
              <Tv size={13} />
            </div>
            <dl className="info-list">
              <div>
                <dt>原作</dt>
                <dd>{anime.source}</dd>
              </div>
              <div>
                <dt>制作</dt>
                <dd>{anime.studio}</dd>
              </div>
              <div>
                <dt>放送</dt>
                <dd>{weekdayLabel(anime.weekday)}</dd>
              </div>
              <div>
                <dt>片长</dt>
                <dd>{anime.duration} 分钟</dd>
              </div>
            </dl>
            <button type="button" className="share-row" onClick={() => void copyLink()}>
              <Share2 size={13} />
              分享这部番
            </button>
          </div>

          <div className="aside-card">
            <div className="aside-card__head">
              <span>你可能还喜欢</span>
              <MessageCircle size={13} />
            </div>
            <div className="related-list">
              {related.map((item) => (
                <button
                  key={item.slug}
                  type="button"
                  className="related-item"
                  onClick={() => navigate(`/anime/${item.slug}`)}
                >
                  <img src={item.cover} alt="" />
                  <span>
                    <strong>{item.title}</strong>
                    <small>
                      {item.genres.slice(0, 2).join(' / ')} · {ratingLabel(item.rating)}
                    </small>
                  </span>
                  <span className="related-item__arrow">→</span>
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>

      <Footer />
    </div>
  )
}
