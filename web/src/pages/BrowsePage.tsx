import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Search, SlidersHorizontal, X } from 'lucide-react'
import { AnimeCard } from '../components/AnimeCard'
import { Footer } from '../components/Footer'
import { cx } from '../lib/format'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'

type SortKey = 'rating' | 'popular' | 'newest' | 'title'

export function BrowsePage() {
  const [params, setParams] = useSearchParams()
  const { items, source, isLoading } = useCatalog()
  const { stats } = useLibrary()
  const query = params.get('q') ?? ''
  const genre = params.get('genre') ?? '全部'
  const status = params.get('status') ?? 'all'
  const [search, setSearch] = useState(query)
  const [sort, setSort] = useState<SortKey>('popular')

  const allGenres = useMemo(
    () => Array.from(new Set(items.flatMap((anime) => anime.genres))).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [items],
  )
  const airingCount = items.filter((anime) => anime.status === 'airing').length
  const finishedCount = items.filter((anime) => anime.status === 'finished').length

  useEffect(() => {
    setSearch(query)
  }, [query])

  const updateParam = (key: string, value: string, defaultValue: string) => {
    const next = new URLSearchParams(params)
    if (!value || value === defaultValue) next.delete(key)
    else next.set(key, value)
    setParams(next, { replace: true })
  }

  const setSearchEverywhere = (value: string) => {
    setSearch(value)
    updateParam('q', value.trim(), '')
  }

  const results = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    const filtered = items.filter((anime) => {
      if (status === 'airing' && anime.status !== 'airing') return false
      if (status === 'finished' && anime.status !== 'finished') return false
      if (genre !== '全部' && !anime.genres.includes(genre)) return false
      if (!keyword) return true
      return [anime.title, anime.titleJa, anime.titleRomaji, anime.studio, ...anime.genres]
        .join(' ')
        .toLowerCase()
        .includes(keyword)
    })
    return filtered.sort((a, b) => {
      if (sort === 'rating') return b.rating - a.rating
      if (sort === 'newest') return (b.date || '').localeCompare(a.date || '')
      if (sort === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      return b.popularity - a.popularity
    })
  }, [items, search, genre, status, sort])

  const reset = () => {
    setSearch('')
    setSort('popular')
    setParams(new URLSearchParams(), { replace: true })
  }

  return (
    <div className="page browse-page">
      <header className="page-hero">
        <div className="page-hero__index">LIBRARY / {String(items.length).padStart(2, '0')}</div>
        <div className="page-hero__row">
          <div>
            <div className="eyebrow">Everything in one island</div>
            <h1 className="page-hero__title">番剧库</h1>
            <p className="page-hero__desc">
              所有已入库与正在连载的番剧。按心情、类型或评分，找到今晚要看的那一部。
            </p>
          </div>
          <div className="page-hero__stats">
            <div>
              <strong>{airingCount}</strong>
              <span>连载中</span>
            </div>
            <div>
              <strong>{finishedCount}</strong>
              <span>已完结</span>
            </div>
            <div>
              <strong>{stats.watching}</strong>
              <span>在追</span>
            </div>
          </div>
        </div>
      </header>

      <section className="filter-panel">
        <div className="filter-panel__top">
          <label className="browse-search">
            <Search size={15} />
            <input
              value={search}
              placeholder="搜索标题、制作公司或类型…"
              onChange={(event) => setSearchEverywhere(event.target.value)}
              aria-label="搜索番剧库"
            />
            {search && (
              <button type="button" onClick={() => setSearchEverywhere('')} aria-label="清除搜索">
                <X size={14} />
              </button>
            )}
          </label>
          <div className="segmented browse-status">
            {[
              ['all', '全部'],
              ['airing', '连载中'],
              ['finished', '已完结'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={cx(status === value && 'is-active')}
                onClick={() => updateParam('status', value, 'all')}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="browse-sort">
            <SlidersHorizontal size={14} />
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value as SortKey)}
              aria-label="排序方式"
            >
              <option value="popular">按热度</option>
              <option value="rating">按评分</option>
              <option value="newest">按时间</option>
              <option value="title">按标题</option>
            </select>
          </label>
        </div>

        <div className="genre-strip">
          {['全部', ...allGenres].map((item) => (
            <button
              key={item}
              type="button"
              className={cx('chip', genre === item && 'is-active')}
              onClick={() => updateParam('genre', item, '全部')}
            >
              {item}
            </button>
          ))}
        </div>
      </section>

      <div className="result-bar">
        <span>
          共 <strong>{results.length}</strong> 部作品
          {search && ` · 匹配「${search}」`}
          {genre !== '全部' && ` · ${genre}`}
        </span>
        <div className="result-bar__meta">
          <span className={cx('data-source', source === 'api' && 'is-api')}>
            {source === 'api'
              ? 'API 数据'
              : source === 'demo'
                ? '演示数据'
                : source === 'loading'
                  ? '加载中'
                  : '目录不可用'}
          </span>
          {(search || genre !== '全部' || status !== 'all') && (
            <button type="button" className="result-bar__reset" onClick={reset}>
              重置筛选 <X size={11} />
            </button>
          )}
        </div>
      </div>

      {results.length > 0 ? (
        <div className="anime-grid anime-grid--library">
          {results.map((anime) => (
            <AnimeCard key={anime.slug} anime={anime} />
          ))}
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
          <p>换一个关键词，或者把筛选条件放宽一点。</p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={reset}>
            清除全部筛选
          </button>
        </div>
      )}

      <Footer />
    </div>
  )
}
