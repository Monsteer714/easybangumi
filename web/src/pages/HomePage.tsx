import { useCallback, useEffect, useMemo, useState, type SyntheticEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowUp,
  BookMarked,
  ChevronRight,
  Clock,
  Compass,
  Flame,
  HardDriveDownload,
  Heart,
  Radio,
  Shapes,
} from 'lucide-react'
import { LogoMark } from '../components/Logo'
import { SiteHeader } from '../components/SiteHeader'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'
import { useTheme } from '../context/ThemeContext'
import { useToast } from '../context/ToastContext'
import { useWideViewport } from '../hooks/useWideViewport'
import { cx } from '../lib/format'
import type { Anime, AnimeStatus, LibraryEntry, ProgressEntry } from '../types'

const CAROUSEL_INTERVAL_MS = 5000
const MAX_BANNERS = 7
const MAX_FOLLOWING = 12
const DEFAULT_GENRES = ['奇幻', '冒险', '恋爱', '科幻', '治愈', '日常']

const STATUS_LABELS: Record<AnimeStatus, string> = {
  airing: '连载中',
  finished: '已完结',
  upcoming: '即将开播',
}

function hideBrokenImage(event: SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.style.visibility = 'hidden'
}

function pickBanners(items: Anime[]): Anime[] {
  return [...items]
    .sort((left, right) => {
      const leftRating = left.rating > 0 ? left.rating : -1
      const rightRating = right.rating > 0 ? right.rating : -1
      if (rightRating !== leftRating) return rightRating - leftRating
      return (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER)
    })
    .slice(0, MAX_BANNERS)
}

function buildGenres(items: Anime[]): string[] {
  const counts = new Map<string, number>()
  for (const anime of items) {
    for (const genre of anime.genres) {
      counts.set(genre, (counts.get(genre) ?? 0) + 1)
    }
  }
  const ranked = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'zh-CN'))
    .map(([genre]) => genre)
  for (const genre of DEFAULT_GENRES) {
    if (ranked.length >= 6) break
    if (!ranked.includes(genre)) ranked.push(genre)
  }
  return ranked.slice(0, 6)
}

function buildYears(items: Anime[]): number[] {
  const years = items
    .map((anime) => anime.year)
    .filter((year): year is number => typeof year === 'number' && year > 0)
  const latest = years.length > 0 ? Math.max(...years) : new Date().getFullYear()
  return Array.from({ length: 8 }, (_, index) => latest - index)
}

function progressPercent(progress: ProgressEntry | undefined): number {
  if (!progress || progress.duration <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((progress.seconds / progress.duration) * 100)))
}

function progressLabel(progress: ProgressEntry | undefined): string {
  if (!progress) return '尚未开看'
  return `看到第 ${progress.episode} 话 ${progressPercent(progress)}%`
}

export function HomePage() {
  const { items, source, isLoading, refresh } = useCatalog()
  const { entries, latestProgress, toggleFollow, isFollowed } = useLibrary()
  const { toast } = useToast()
  const { theme } = useTheme()
  const wide = useWideViewport()
  const [bannerIndex, setBannerIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [bannerFallbackSlug, setBannerFallbackSlug] = useState<string | null>(null)
  const unavailable = source === 'unavailable'

  const banners = useMemo(() => pickBanners(items), [items])
  const activeIndex = banners.length > 0 ? bannerIndex % banners.length : 0
  const activeAnime = banners.length > 0 ? banners[activeIndex] : undefined
  const activeProgress = activeAnime ? latestProgress(activeAnime.slug) : undefined
  const activeWatchHref = activeAnime
    ? `/watch/${activeAnime.slug}/${activeProgress?.episode ?? 1}`
    : '/index'
  const followed = activeAnime ? isFollowed(activeAnime.slug) : false
  const heroCover = activeAnime
    ? activeAnime.bannerCover && bannerFallbackSlug !== activeAnime.slug
      ? activeAnime.bannerCover
      : activeAnime.cover
    : ''

  useEffect(() => {
    if (paused || banners.length < 2) return
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduceMotion) return
    const timer = window.setInterval(() => {
      setBannerIndex((index) => (index + 1) % banners.length)
    }, CAROUSEL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [banners.length, paused])

  const handleFollow = () => {
    if (!activeAnime) return
    const next = toggleFollow(activeAnime.slug)
    toast(next ? '已加入追番' : '已取消追番')
  }

  const handleHeroCoverError = (event: SyntheticEvent<HTMLImageElement>) => {
    if (activeAnime?.bannerCover && bannerFallbackSlug !== activeAnime.slug) {
      setBannerFallbackSlug(activeAnime.slug)
      return
    }
    hideBrokenImage(event)
  }

  return (
    <div className="bh-home" data-theme={theme}>
      <SiteHeader variant={wide ? 'scroll' : 'overlay'} />

      <main>
        <section
          className={cx('bh-hero', !activeAnime && 'bh-hero--empty', paused && 'is-paused')}
          aria-label="精选番剧"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
        >
          {activeAnime ? (
            <>
              <div className="bh-hero__backdrop" aria-hidden="true">
                <img
                  className="bh-hero__bg-blur"
                  src={heroCover}
                  alt=""
                  onError={handleHeroCoverError}
                />
                <img
                  key={`${activeAnime.slug}-${heroCover}`}
                  className="bh-hero__bg"
                  src={heroCover}
                  alt=""
                  onError={handleHeroCoverError}
                />
              </div>
              <div className="bh-hero__shade" aria-hidden="true" />
              <Link
                to={activeWatchHref}
                className="bh-hero__banner-link"
                aria-label={`播放《${activeAnime.title}》`}
              />

              <div className="bh-hero__content">
                <div className="bh-hero__info">
                  <div className="bh-hero__eyebrow">
                    <span className="bh-hero__badge">{STATUS_LABELS[activeAnime.status]}</span>
                    <span>{activeAnime.year ?? '年份待定'}</span>
                    {activeAnime.genres.length > 0 && (
                      <span>{activeAnime.genres.slice(0, 3).join(' · ')}</span>
                    )}
                  </div>
                  <h1 className="bh-hero__title">{activeAnime.title}</h1>
                  {(activeAnime.titleJa || activeAnime.studio) && (
                    <p className="bh-hero__subtitle">
                      {[activeAnime.titleJa, activeAnime.studio].filter(Boolean).join(' · ')}
                    </p>
                  )}
                  <p className="bh-hero__desc">
                    {activeAnime.synopsis ||
                      `共 ${activeAnime.totalEpisodes || activeAnime.airedEpisodes || 0} 话 · ${
                        activeAnime.genres.join(' / ') || '番剧'
                      }`}
                  </p>
                  <div className="bh-hero__meta">
                    {activeAnime.rating > 0 && (
                      <span className="bh-hero__score">★ {activeAnime.rating.toFixed(1)}</span>
                    )}
                    {activeAnime.airedEpisodes > 0 && (
                      <span>更新至第 {activeAnime.airedEpisodes} 话</span>
                    )}
                    {activeAnime.totalEpisodes > 0 && (
                      <span>全 {activeAnime.totalEpisodes} 话</span>
                    )}
                  </div>
                </div>

                <div className="bh-hero__float">
                  <button
                    type="button"
                    className={cx('bh-hero__follow', followed && 'is-followed')}
                    aria-pressed={followed}
                    aria-label={followed ? '取消追番' : '追番'}
                    onClick={handleFollow}
                  >
                    <Heart size={20} fill={followed ? 'currentColor' : 'none'} />
                  </button>
                </div>
              </div>

              <div className="bh-hero__strip-wrap">
                <div className="bh-hero__strip" role="group" aria-label="轮播番剧">
                  {banners.map((anime, index) => {
                    const isActive = index === activeIndex
                    return (
                      <button
                        key={anime.slug}
                        type="button"
                        className={cx('bh-hero__thumb', isActive && 'is-active')}
                        aria-label={`切换至 ${anime.title}`}
                        aria-pressed={isActive}
                        onClick={() => setBannerIndex(index)}
                      >
                        <img src={anime.cover} alt="" loading="lazy" onError={hideBrokenImage} />
                        <span className="bh-hero__thumb-title">{anime.title}</span>
                        {isActive && (
                          <span className="bh-hero__thumb-progress" aria-hidden="true" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="bh-hero__empty">
              <div className="bh-hero__eyebrow">
                <span className="bh-hero__badge">EasyBangumi</span>
              </div>
              <h1 className="bh-hero__title">
                {isLoading
                  ? '正在加载番剧目录…'
                  : unavailable
                    ? '番剧目录暂时不可用'
                    : '发现你的下一部番剧'}
              </h1>
              <p className="bh-hero__desc">
                {isLoading
                  ? '正在获取最新番剧与封面，请稍候。'
                  : unavailable
                    ? '目录 API 暂不可达，页面不会用演示数据代替。请确认后端已启动。'
                    : '番剧目录暂无内容，导入番剧后就会出现在这里。'}
              </p>
              {!isLoading && (
                <div className="bh-hero__empty-actions">
                  {unavailable ? (
                    <button
                      type="button"
                      className="bh-btn bh-btn--primary"
                      onClick={() => void refresh()}
                    >
                      重试
                    </button>
                  ) : (
                    <Link to="/index" className="bh-btn bh-btn--primary">
                      浏览番剧索引
                    </Link>
                  )}
                  <Link to="/manage" className="bh-btn">
                    前往入库管理
                  </Link>
                </div>
              )}
            </div>
          )}
        </section>

        <div className="bh-content">
          {!isLoading && unavailable && (
            <div className="bh-catalog-banner" role="status">
              目录 API 暂不可达，页面不会用演示数据代替。请确认后端已启动。
            </div>
          )}
          <HomeCategories items={items} />
          <FollowingSection items={items} entries={entries} latestProgress={latestProgress} />
        </div>
      </main>

      <FloatingRail />
      <HomeFooter />
    </div>
  )
}

function HomeCategories({ items }: { items: Anime[] }) {
  const genres = buildGenres(items)
  const years = buildYears(items)

  return (
    <section className="bh-categories" aria-label="番剧分类">
      <article className="bh-cat-card bh-cat-card--pink">
        <Link to="/index" className="bh-cat-card__head">
          <span>番剧索引</span>
          <ChevronRight size={18} />
        </Link>
        <div className="bh-cat-card__links bh-cat-card__links--cols2">
          <Link to="/index">全部番剧</Link>
          <Link to="/index?status=airing">连载中</Link>
          <Link to="/index?status=finished">已完结</Link>
          <Link to="/library">我的追番</Link>
        </div>
        <Flame className="bh-cat-card__watermark" size={96} aria-hidden="true" />
      </article>

      <article className="bh-cat-card bh-cat-card--green">
        <Link to="/index" className="bh-cat-card__head">
          <span>类型风格</span>
          <ChevronRight size={18} />
        </Link>
        <div className="bh-cat-card__links bh-cat-card__links--cols3">
          {genres.map((genre) => (
            <Link key={genre} to={`/index?q=${encodeURIComponent(genre)}`}>
              {genre}
            </Link>
          ))}
        </div>
        <Shapes className="bh-cat-card__watermark" size={94} aria-hidden="true" />
      </article>

      <article className="bh-cat-card bh-cat-card--blue">
        <Link to="/index" className="bh-cat-card__head">
          <span>首播时间</span>
          <ChevronRight size={18} />
        </Link>
        <div className="bh-cat-card__links bh-cat-card__links--cols4">
          {years.map((year) => (
            <Link key={year} to={`/index?year=${year}`}>
              {year}
            </Link>
          ))}
        </div>
        <Clock className="bh-cat-card__watermark" size={96} aria-hidden="true" />
      </article>
    </section>
  )
}

interface FollowingItem {
  anime: Anime
  progress: ProgressEntry | undefined
  order: number
}

function FollowingSection({
  items,
  entries,
  latestProgress,
}: {
  items: Anime[]
  entries: LibraryEntry[]
  latestProgress: (slug: string) => ProgressEntry | undefined
}) {
  const watching = useMemo<FollowingItem[]>(() => {
    const animeBySlug = new Map(items.map((anime) => [anime.slug, anime]))
    return entries
      .filter((entry) => entry.status === 'watching')
      .flatMap((entry) => {
        const anime = animeBySlug.get(entry.slug)
        if (!anime) return []
        const progress = latestProgress(entry.slug)
        return [{ anime, progress, order: progress?.updatedAt ?? entry.addedAt }]
      })
      .sort((left, right) => right.order - left.order)
      .slice(0, MAX_FOLLOWING)
  }, [entries, items, latestProgress])

  return (
    <section className="bh-following" aria-labelledby="bh-following-title">
      <div className="bh-section-head">
        <h2 id="bh-following-title" className="bh-section-title">
          <Heart size={22} fill="currentColor" /> 正在追
        </h2>
        <Link to="/library" className="bh-section-more">
          <BookMarked size={14} /> 我的追番
        </Link>
      </div>

      {watching.length > 0 ? (
        <div className="bh-following__grid">
          {watching.map(({ anime, progress }) => {
            const percent = progressPercent(progress)
            const target = `/watch/${anime.slug}/${progress?.episode ?? 1}`
            return (
              <Link key={anime.slug} to={target} className="bh-follow-card">
                <div className="bh-follow-card__cover">
                  <img src={anime.cover} alt="" loading="lazy" onError={hideBrokenImage} />
                  <span className="bh-follow-card__progress">{progressLabel(progress)}</span>
                  {progress && (
                    <span className="bh-follow-card__bar" aria-hidden="true">
                      <span style={{ width: `${percent}%` }} />
                    </span>
                  )}
                </div>
                <span className="bh-follow-card__title">{anime.title}</span>
              </Link>
            )
          })}
        </div>
      ) : (
        <div className="bh-following__empty">
          <Heart size={28} />
          <div>
            <strong>还没有正在追的番剧</strong>
            <p>去番剧索引挑一部喜欢的作品，开始记录你的追番进度。</p>
          </div>
          <Link to="/index" className="bh-empty-link">
            去番剧索引
          </Link>
        </div>
      )}
    </section>
  )
}

const RAIL_LINKS = [
  { to: '/index', label: '番剧', icon: Compass },
  { to: '/library', label: '追番', icon: BookMarked },
  { to: '/rooms', label: '放映室', icon: Radio },
  { to: '/manage', label: '入库', icon: HardDriveDownload },
]

function FloatingRail() {
  const scrollTop = useCallback(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  return (
    <aside className="bh-rail" aria-label="快捷入口">
      <nav className="bh-rail__group">
        {RAIL_LINKS.map((item) => {
          const Icon = item.icon
          return (
            <Link key={item.to} to={item.to} className="bh-rail__item">
              <Icon size={18} />
              <span>{item.label}</span>
            </Link>
          )
        })}
      </nav>
      <button type="button" className="bh-rail__top" aria-label="回到顶部" onClick={scrollTop}>
        <ArrowUp size={20} />
      </button>
    </aside>
  )
}

function HomeFooter() {
  return (
    <footer className="bh-footer">
      <div className="bh-footer__inner">
        <div className="bh-footer__brand">
          <LogoMark />
          <span>EasyBangumi</span>
        </div>
        <nav className="bh-footer__links" aria-label="页脚导航">
          <Link to="/index">番剧索引</Link>
          <Link to="/library">我的追番</Link>
          <Link to="/rooms">放映室</Link>
          <Link to="/manage">入库管理</Link>
        </nav>
        <span>数据来源 Bangumi · © 2026 EasyBangumi</span>
      </div>
    </footer>
  )
}
