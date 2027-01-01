import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Clock, Search } from 'lucide-react'
import { ApiError } from '../api/client'
import { getProgressHistory } from '../api/library'
import { Footer } from '../components/Footer'
import { useAuth } from '../context/AuthContext'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'
import { episodeLabel } from '../lib/format'
import {
  formatHistoryClock,
  groupHistoryByDay,
  historyItemFromApi,
  historyProgressPercent,
  historySeenLabel,
  localHistoryItems,
  matchesHistoryQuery,
  type HistoryItemView,
} from '../lib/history'

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 250

function HistoryCard({ item }: { item: HistoryItemView }) {
  return (
    <Link to={`/watch/${item.slug}/${item.episodeNumber}`} className="history-card">
      <span className="history-card__thumb">
        {item.cover ? (
          <img src={item.cover} alt="" loading="lazy" />
        ) : (
          <span className="history-card__placeholder" aria-hidden="true">
            {item.title.slice(0, 1)}
          </span>
        )}
        <span className="history-card__progress" aria-hidden="true">
          <i style={{ width: `${historyProgressPercent(item)}%` }} />
        </span>
        <span className="history-card__badge">{historySeenLabel(item)}</span>
      </span>
      <strong className="history-card__title">{item.title}</strong>
      <span className="history-card__meta">
        <span>
          {episodeLabel(item.episodeNumber)}
          {item.episodeTitle ? ` · ${item.episodeTitle}` : ''}
        </span>
        <time dateTime={new Date(item.updatedAt).toISOString()}>
          {formatHistoryClock(item.updatedAt)}
        </time>
      </span>
    </Link>
  )
}

export function HistoryPage() {
  const { status: authStatus } = useAuth()
  const { progress } = useLibrary()
  const { items: catalogItems } = useCatalog()
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [remoteItems, setRemoteItems] = useState<HistoryItemView[]>([])
  const [remoteCursor, setRemoteCursor] = useState<string | null>(null)
  const [remoteState, setRemoteState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreFailed, setLoadMoreFailed] = useState(false)
  const [localLimit, setLocalLimit] = useState(PAGE_SIZE)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedQuery(query.trim())
      setLocalLimit(PAGE_SIZE)
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query])

  const catalogBySlug = useMemo(
    () => new Map(catalogItems.map((anime) => [anime.slug, anime])),
    [catalogItems],
  )
  const localItems = useMemo(
    () => localHistoryItems(progress, catalogBySlug),
    [progress, catalogBySlug],
  )
  const localFiltered = useMemo(
    () => localItems.filter((item) => matchesHistoryQuery(item, appliedQuery)),
    [localItems, appliedQuery],
  )

  useEffect(() => {
    if (authStatus !== 'authenticated') return
    const controller = new AbortController()
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setRemoteState('loading')
      setRemoteError(null)
      setLoadMoreFailed(false)
      getProgressHistory({ q: appliedQuery || undefined, limit: PAGE_SIZE }, controller.signal)
        .then((page) => {
          if (!active || controller.signal.aborted) return
          setRemoteItems(page.items.map(historyItemFromApi))
          setRemoteCursor(page.nextCursor)
          setRemoteState('ready')
        })
        .catch((error: unknown) => {
          if (!active || controller.signal.aborted) return
          setRemoteError(
            error instanceof ApiError && error.status === 401
              ? '登录状态已失效，请重新登录。'
              : '观看历史加载失败，请稍后重试。',
          )
          setRemoteState('error')
        })
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [authStatus, appliedQuery, retryToken])

  const isAuthenticated = authStatus === 'authenticated'
  const loading = authStatus === 'loading' || (isAuthenticated && remoteState === 'loading')
  const failed = isAuthenticated && remoteState === 'error'
  const items = isAuthenticated ? remoteItems : localFiltered.slice(0, localLimit)
  const hasMore = isAuthenticated ? remoteCursor !== null : localLimit < localFiltered.length
  const groups = useMemo(() => groupHistoryByDay(items), [items])

  const loadMore = async () => {
    if (loadingMore) return
    if (!isAuthenticated) {
      setLocalLimit((current) => current + PAGE_SIZE)
      return
    }
    if (!remoteCursor) return
    setLoadingMore(true)
    setLoadMoreFailed(false)
    try {
      const page = await getProgressHistory({
        q: appliedQuery || undefined,
        cursor: remoteCursor,
        limit: PAGE_SIZE,
      })
      setRemoteItems((current) => {
        const seen = new Set(current.map((item) => item.episodeId))
        return [
          ...current,
          ...page.items.map(historyItemFromApi).filter((item) => !seen.has(item.episodeId)),
        ]
      })
      setRemoteCursor(page.nextCursor)
    } catch {
      setLoadMoreFailed(true)
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <div className="page history-page">
      <header className="simple-head">
        <h1>观看历史</h1>
        <form className="history-search" role="search" onSubmit={(event) => event.preventDefault()}>
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索番剧标题"
            aria-label="搜索观看历史"
          />
        </form>
      </header>

      {loading ? (
        <div className="history-status" role="status">
          加载中…
        </div>
      ) : failed ? (
        <div className="history-status history-status--error" role="alert">
          <p>{remoteError ?? '观看历史加载失败，请稍后重试。'}</p>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setRetryToken((current) => current + 1)}
          >
            重试
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <Clock size={24} />
          <h3>{appliedQuery ? '没有找到匹配的观看记录' : '还没有观看记录'}</h3>
          <p>{appliedQuery ? '换个关键词试试。' : '看过的番剧会出现在这里。'}</p>
        </div>
      ) : (
        <div className="history-timeline">
          {groups.map((group) => (
            <section className="history-day" key={group.key} aria-label={group.label}>
              <div className="history-day__rail">
                <span className="history-day__dot" aria-hidden="true" />
                <h2>{group.label}</h2>
              </div>
              <div className="history-grid">
                {group.items.map((item) => (
                  <HistoryCard key={item.episodeId} item={item} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {!loading && !failed && hasMore && (
        <div className="history-more">
          {loadMoreFailed && (
            <p className="history-more__error" role="alert">
              加载更多失败，请重试。
            </p>
          )}
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {loadingMore ? '加载中…' : loadMoreFailed ? '重试加载更多' : '加载更多'}
          </button>
        </div>
      )}

      <Footer />
    </div>
  )
}
