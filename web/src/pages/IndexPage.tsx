import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  SlidersHorizontal,
  Star,
} from 'lucide-react'
import { Footer } from '../components/Footer'
import { SiteHeader } from '../components/SiteHeader'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'
import { cx, ratingLabel, todayWeekday } from '../lib/format'
import type { Anime } from '../types'

const PAGE_SIZE = 20
const BANNER_STORAGE_KEY = 'easybangumi.index.banner'

function pickBannerAnime(items: Anime[]): Anime | undefined {
  const candidates = items.filter((anime) => Boolean(anime.bannerCover))
  if (candidates.length === 0) return undefined
  let previous: string | null = null
  try {
    previous = window.sessionStorage.getItem(BANNER_STORAGE_KEY)
  } catch {
    previous = null
  }
  const pool =
    candidates.length > 1 && previous
      ? candidates.filter((anime) => anime.slug !== previous)
      : candidates
  const picked = pool[Math.floor(Math.random() * pool.length)] ?? candidates[0]
  if (picked) {
    try {
      window.sessionStorage.setItem(BANNER_STORAGE_KEY, picked.slug)
    } catch {
      // Storage can be unavailable in private/locked-down contexts.
    }
  }
  return picked
}

function useWideViewport(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 921px)').matches
      : true,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 921px)')
    const update = () => setWide(media.matches)
    update()
    if (typeof media.addEventListener === 'function') media.addEventListener('change', update)
    else media.addListener?.(update)
    return () => {
      if (typeof media.removeEventListener === 'function')
        media.removeEventListener('change', update)
      else media.removeListener?.(update)
    }
  }, [])
  return wide
}

type IndexStatus = 'all' | 'airing' | 'finished'
type IndexSortKey = 'popularity' | 'updated' | 'rating' | 'plays' | 'date'
type SortDirection = 'asc' | 'desc'

const SORT_OPTIONS: Array<{ value: IndexSortKey; label: string; lockedDesc?: boolean }> = [
  { value: 'popularity', label: '追番人数' },
  { value: 'updated', label: '更新时间' },
  { value: 'rating', label: '最高评分', lockedDesc: true },
  { value: 'plays', label: '播放数量' },
  { value: 'date', label: '开播时间' },
]

const SEASON_MONTHS: Record<string, number> = {
  冬: 1,
  春: 4,
  夏: 7,
  秋: 10,
}

const STATUS_OPTIONS: Array<{ value: IndexStatus; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'airing', label: '连载' },
  { value: 'finished', label: '完结' },
]

const SEASON_OPTIONS = [
  { value: 'all', label: '全部', season: '' },
  { value: '1', label: '1月', season: '冬' },
  { value: '4', label: '4月', season: '春' },
  { value: '7', label: '7月', season: '夏' },
  { value: '10', label: '10月', season: '秋' },
] as const

function sortValue(anime: Anime, sort: IndexSortKey, today: number): number {
  switch (sort) {
    case 'popularity':
      return anime.popularity > 0 ? anime.popularity : anime.votes
    case 'updated': {
      if (!anime.weekday) return -1
      const daysAgo = (today - anime.weekday + 7) % 7
      return 7 - daysAgo
    }
    case 'rating':
      return anime.rating
    case 'plays':
      return anime.votes > 0 ? anime.votes : anime.popularity
    case 'date':
      return (anime.year ?? 0) * 100 + (SEASON_MONTHS[anime.season] ?? 1)
  }
}

function hideBrokenImage(event: SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.style.visibility = 'hidden'
}

function statusMeta(anime: Anime): string {
  if (anime.status === 'airing') return `连载至 ${anime.airedEpisodes} 话`
  if (anime.status === 'finished') return `全 ${anime.totalEpisodes} 话`
  return '即将开播'
}

function paginationItems(current: number, total: number): Array<number | 'gap' | 'gap-end'> {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)
  const pages = new Set<number>([1, total, current - 1, current, current + 1])
  if (current <= 3) [2, 3, 4].forEach((page) => pages.add(page))
  if (current >= total - 2) [total - 3, total - 2, total - 1].forEach((page) => pages.add(page))

  const sorted = [...pages].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b)
  const items: Array<number | 'gap' | 'gap-end'> = []
  sorted.forEach((page, index) => {
    const previous = sorted[index - 1]
    if (previous !== undefined && page - previous > 1) {
      if (page - previous === 2) {
        items.push(previous + 1)
      } else {
        items.push(previous === 1 ? 'gap' : 'gap-end')
      }
    }
    items.push(page)
  })
  return items
}

export function IndexPage() {
  const [params, setParams] = useSearchParams()
  const { items, source, isLoading } = useCatalog()
  const { latestProgress } = useLibrary()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const wide = useWideViewport()
  const [bannerSlug, setBannerSlug] = useState<string | null>(null)
  const bannerPickedRef = useRef(false)

  useEffect(() => {
    if (items.length === 0) return
    let active = true
    queueMicrotask(() => {
      if (!active || bannerPickedRef.current) return
      const picked = pickBannerAnime(items)
      if (!picked) return
      bannerPickedRef.current = true
      setBannerSlug(picked.slug)
    })
    return () => {
      active = false
    }
  }, [items])

  const bannerAnime = useMemo(
    () => (bannerSlug ? items.find((anime) => anime.slug === bannerSlug) : undefined),
    [items, bannerSlug],
  )

  const query = (params.get('q') ?? '').trim()
  const requestedStatus = params.get('status')
  const status: IndexStatus =
    requestedStatus === 'airing' || requestedStatus === 'finished' ? requestedStatus : 'all'
  const yearParam = params.get('year')
  const year = yearParam && /^\d{1,4}$/.test(yearParam) ? Number(yearParam) : null
  const requestedSeason = params.get('season')
  const seasonOption =
    SEASON_OPTIONS.find((option) => option.value === requestedSeason) ?? SEASON_OPTIONS[0]
  const requestedSort = params.get('sort')
  const sortOption =
    SORT_OPTIONS.find((option) => option.value === requestedSort) ?? SORT_OPTIONS[0]
  const requestedOrder = params.get('order')
  const sortDirection: SortDirection =
    sortOption.lockedDesc || requestedOrder !== 'asc' ? 'desc' : 'asc'
  const today = todayWeekday()

  const years = useMemo(() => {
    const itemYears = items
      .map((anime) => anime.year)
      .filter((value): value is number => typeof value === 'number' && value > 0)
    const start = Math.max(new Date().getFullYear(), ...itemYears)
    const end = Math.min(2014, ...itemYears)
    const list: number[] = []
    for (let year = start; year >= end; year -= 1) list.push(year)
    return list
  }, [items])

  const results = useMemo(() => {
    const keyword = query.toLowerCase()
    return items
      .filter((anime) => {
        if (status !== 'all' && anime.status !== status) return false
        if (year !== null && anime.year !== year) return false
        if (seasonOption.season && anime.season !== seasonOption.season) return false
        if (!keyword) return true
        return [anime.title, anime.titleJa, anime.titleRomaji, anime.studio, ...anime.genres]
          .join(' ')
          .toLowerCase()
          .includes(keyword)
      })
      .sort((left, right) => {
        const leftValue = sortValue(left, sortOption.value, today)
        const rightValue = sortValue(right, sortOption.value, today)
        const primary = (leftValue - rightValue) * (sortDirection === 'asc' ? 1 : -1)
        if (primary !== 0) return primary
        if (right.rating !== left.rating) return right.rating - left.rating
        if (right.votes !== left.votes) return right.votes - left.votes
        const leftRank = left.rank ?? Number.MAX_SAFE_INTEGER
        const rightRank = right.rank ?? Number.MAX_SAFE_INTEGER
        if (leftRank !== rightRank) return leftRank - rightRank
        return left.slug.localeCompare(right.slug)
      })
  }, [items, query, status, year, seasonOption.season, sortOption.value, sortDirection, today])

  const totalPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE))
  const parsedPage = Number(params.get('page'))
  const page =
    Number.isInteger(parsedPage) && parsedPage >= 1 ? Math.min(parsedPage, totalPages) : 1
  const pageResults = results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const hasFilters = Boolean(query) || status !== 'all' || year !== null || seasonOption.season

  const updateParams = (changes: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    if (resetPage) next.delete('page')
    setParams(next, { replace: true })
  }

  const goToPage = (nextPage: number) => {
    const safePage = Math.min(totalPages, Math.max(1, nextPage))
    updateParams({ page: safePage === 1 ? null : String(safePage) }, false)
    window.scrollTo({ top: 0 })
  }

  const handleSort = (option: (typeof SORT_OPTIONS)[number]) => {
    const active = sortOption.value === option.value
    const nextDirection: SortDirection =
      active && !option.lockedDesc && sortDirection === 'desc' ? 'asc' : 'desc'
    updateParams({
      sort: option.value === 'popularity' && nextDirection === 'desc' ? null : option.value,
      order: nextDirection === 'asc' ? 'asc' : null,
    })
  }

  const resetAll = () => {
    setParams(new URLSearchParams(), { replace: true })
  }

  const sourceLabel =
    source === 'api'
      ? 'API 数据'
      : source === 'demo'
        ? '演示数据'
        : source === 'loading'
          ? '加载中'
          : '目录不可用'

  const bannerEpisode = bannerAnime ? (latestProgress(bannerAnime.slug)?.episode ?? 1) : 1

  return (
    <div className="index-page">
      <SiteHeader variant={wide ? 'overlay' : 'solid'} />
      <section className="index-banner" aria-label="随机推荐番剧">
        {bannerAnime?.bannerCover ? (
          <Link
            to={`/watch/${bannerAnime.slug}/${bannerEpisode}`}
            className="index-banner__link"
            aria-label={`播放《${bannerAnime.title}》`}
          >
            <img className="index-banner__img" src={bannerAnime.bannerCover} alt="" />
            <span className="index-banner__shade" aria-hidden="true" />
          </Link>
        ) : (
          <span className="index-banner__shade" aria-hidden="true" />
        )}
      </section>
      <div className="page index-content">
        <header className="index-head">
          <h1 className="index-head__title">番剧索引</h1>
        </header>

        <div className="index-layout">
          <aside className={cx('index-filters', filtersOpen && 'is-open')} aria-label="筛选">
            <button
              type="button"
              className="index-filters__toggle"
              aria-expanded={filtersOpen}
              aria-controls="index-filters-panel"
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <span>
                <SlidersHorizontal size={15} aria-hidden="true" /> 筛选
              </span>
              <ChevronDown size={16} className="index-filters__chevron" aria-hidden="true" />
            </button>
            <div className="index-filters__panel" id="index-filters-panel">
              <h2 className="index-filters__head">筛选</h2>

              <div className="index-filters__group" role="group" aria-label="状态">
                <span className="index-filters__label">状态</span>
                <div className="index-filters__options">
                  {STATUS_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={cx('index-filter-option', status === option.value && 'is-active')}
                      aria-pressed={status === option.value}
                      onClick={() =>
                        updateParams({ status: option.value === 'all' ? null : option.value })
                      }
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="index-filters__group" role="group" aria-label="年份">
                <span className="index-filters__label">年份</span>
                <div className="index-filters__options">
                  <button
                    type="button"
                    className={cx('index-filter-option', year === null && 'is-active')}
                    aria-pressed={year === null}
                    onClick={() => updateParams({ year: null })}
                  >
                    全部
                  </button>
                  {years.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={cx('index-filter-option', year === option && 'is-active')}
                      aria-pressed={year === option}
                      onClick={() => updateParams({ year: String(option) })}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>

              <div className="index-filters__group" role="group" aria-label="季度">
                <span className="index-filters__label">季度</span>
                <div className="index-filters__options">
                  {SEASON_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={cx(
                        'index-filter-option',
                        seasonOption.value === option.value && 'is-active',
                      )}
                      aria-pressed={seasonOption.value === option.value}
                      onClick={() =>
                        updateParams({ season: option.value === 'all' ? null : option.value })
                      }
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </aside>

          <main className="index-main">
            <div className="index-sort" role="group" aria-label="排序">
              {SORT_OPTIONS.map((option) => {
                const active = sortOption.value === option.value
                const direction = active ? sortDirection : 'desc'
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={cx(
                      'index-sort__item',
                      active && 'is-active',
                      option.lockedDesc && 'is-locked',
                    )}
                    aria-pressed={active}
                    title={
                      option.lockedDesc
                        ? '按评分从高到低排序'
                        : active
                          ? `当前${direction === 'desc' ? '降序' : '升序'}，点击切换`
                          : `按${option.label}降序排序`
                    }
                    onClick={() => handleSort(option)}
                  >
                    <span>{option.label}</span>
                    <span className="index-sort__arrows" aria-hidden="true">
                      {!option.lockedDesc && (
                        <span
                          className={cx(
                            'index-sort__arrow',
                            'index-sort__arrow--up',
                            active && direction === 'asc' && 'is-active',
                          )}
                        />
                      )}
                      <span
                        className={cx(
                          'index-sort__arrow',
                          'index-sort__arrow--down',
                          active && direction === 'desc' && 'is-active',
                        )}
                      />
                    </span>
                  </button>
                )
              })}
            </div>

            <div className="index-resultbar">
              <div className="index-resultbar__summary">
                <span>
                  共 <strong>{results.length}</strong> 部作品
                </span>
                {query && (
                  <span className="index-search-note">
                    搜索「{query}」
                    <button
                      type="button"
                      aria-label="清除搜索关键词"
                      onClick={() => updateParams({ q: null })}
                    >
                      清除
                    </button>
                  </span>
                )}
              </div>
              <div className="index-resultbar__meta">
                <span className={cx('data-source', source === 'api' && 'is-api')}>
                  {sourceLabel}
                </span>
              </div>
            </div>

            {pageResults.length > 0 ? (
              <>
                <div className="index-grid">
                  {pageResults.map((anime) => {
                    const episode = latestProgress(anime.slug)?.episode ?? 1
                    const href = `/watch/${anime.slug}/${episode}`
                    return (
                      <article key={anime.slug} className="index-card">
                        <Link
                          className="index-card__link"
                          to={href}
                          aria-label={`播放《${anime.title}》`}
                        >
                          <span className="index-card__poster">
                            <img
                              src={anime.cover}
                              alt=""
                              loading="lazy"
                              onError={hideBrokenImage}
                            />
                            <span className="index-card__rating">
                              {anime.rating > 0 && (
                                <Star size={11} fill="currentColor" aria-hidden="true" />
                              )}
                              {anime.rating > 0 ? ratingLabel(anime.rating) : '暂无评分'}
                            </span>
                          </span>
                          <span className="index-card__title" title={anime.title}>
                            {anime.title}
                          </span>
                          <span className="index-card__meta">{statusMeta(anime)}</span>
                        </Link>
                      </article>
                    )
                  })}
                </div>

                {totalPages > 1 && (
                  <nav className="index-pagination" aria-label="番剧索引分页">
                    <button
                      type="button"
                      className="index-page-btn index-page-btn--nav"
                      onClick={() => goToPage(page - 1)}
                      disabled={page <= 1}
                    >
                      <ChevronLeft size={14} aria-hidden="true" /> 上一页
                    </button>
                    {paginationItems(page, totalPages).map((item) =>
                      typeof item === 'number' ? (
                        <button
                          key={item}
                          type="button"
                          className={cx('index-page-btn', item === page && 'is-active')}
                          aria-current={item === page ? 'page' : undefined}
                          onClick={() => goToPage(item)}
                        >
                          {item}
                        </button>
                      ) : (
                        <span key={item} className="index-page-gap" aria-hidden="true">
                          …
                        </span>
                      ),
                    )}
                    <button
                      type="button"
                      className="index-page-btn index-page-btn--nav"
                      onClick={() => goToPage(page + 1)}
                      disabled={page >= totalPages}
                    >
                      下一页 <ChevronRight size={14} aria-hidden="true" />
                    </button>
                    <span className="index-pagination__info">
                      共 {totalPages} 页 / {results.length} 部
                    </span>
                  </nav>
                )}
              </>
            ) : isLoading && items.length === 0 ? (
              <div className="empty-state">
                <Search size={26} />
                <h3>正在加载番剧目录…</h3>
                <p>稍等片刻。</p>
              </div>
            ) : !isLoading && items.length === 0 && source === 'unavailable' ? (
              <div className="empty-state">
                <Search size={26} />
                <h3>目录 API 暂不可达</h3>
                <p>请确认后端已启动，然后刷新页面。演示数据不会在生产模式下填充目录。</p>
              </div>
            ) : (
              <div className="empty-state">
                <Search size={26} />
                <h3>没有找到匹配的番剧</h3>
                <p>换一个状态、年份或季度试试。</p>
                {hasFilters && (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={resetAll}>
                    清除全部筛选
                  </button>
                )}
              </div>
            )}
          </main>
        </div>

        <Footer />
      </div>
    </div>
  )
}
