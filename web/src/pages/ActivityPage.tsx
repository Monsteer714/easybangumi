import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { getAnimeUpdates } from '../api/catalog'
import { Footer } from '../components/Footer'
import { demoAnimeUpdates } from '../data/demoUpdates'
import { animeUpdateFromApi, formatUpdateDay, type AnimeUpdateView } from '../lib/activity'
import { episodeLabel } from '../lib/format'
import { DEMO_MODE } from '../lib/runtime'

const PAGE_SIZE = 20

interface RemoteState {
  status: 'loading' | 'ready' | 'error'
  items: AnimeUpdateView[]
  nextCursor: string | null
}

function ActivityCard({ item }: { item: AnimeUpdateView }) {
  return (
    <article className="activity-card">
      <header className="activity-card__head">
        <span className="activity-card__avatar" aria-hidden="true">
          {item.cover ? <img src={item.cover} alt="" loading="lazy" /> : item.title.slice(0, 1)}
        </span>
        <div className="activity-card__head-text">
          <strong>{item.title}</strong>
          <span>{formatUpdateDay(item.day)} · 更新了</span>
        </div>
      </header>
      <Link to={`/watch/${item.slug}/${item.episodeNumber}`} className="activity-card__body">
        <span className="activity-card__media">
          {item.banner ? (
            <img src={item.banner} alt="" loading="lazy" />
          ) : (
            <span className="activity-card__placeholder" aria-hidden="true">
              {item.title.slice(0, 1)}
            </span>
          )}
        </span>
        <span className="activity-card__info">
          <strong>{item.title}</strong>
          <span className="activity-card__episode">
            更新至 {episodeLabel(item.episodeNumber)}
            {item.episodeTitle ? ` · ${item.episodeTitle}` : ''}
          </span>
        </span>
      </Link>
    </article>
  )
}

export function ActivityPage() {
  const demoItems = useMemo(() => (DEMO_MODE ? demoAnimeUpdates() : []), [])
  const [demoLimit, setDemoLimit] = useState(PAGE_SIZE)
  const [remote, setRemote] = useState<RemoteState>({
    status: 'loading',
    items: [],
    nextCursor: null,
  })
  const [retryToken, setRetryToken] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreFailed, setLoadMoreFailed] = useState(false)

  useEffect(() => {
    if (DEMO_MODE) return
    const controller = new AbortController()
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setRemote({ status: 'loading', items: [], nextCursor: null })
      setLoadMoreFailed(false)
      getAnimeUpdates({ limit: PAGE_SIZE }, { signal: controller.signal })
        .then((page) => {
          if (!active || controller.signal.aborted) return
          setRemote({
            status: 'ready',
            items: page.items.map(animeUpdateFromApi),
            nextCursor: page.nextCursor,
          })
        })
        .catch(() => {
          if (!active || controller.signal.aborted) return
          setRemote({ status: 'error', items: [], nextCursor: null })
        })
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [retryToken])

  const loading = !DEMO_MODE && remote.status === 'loading'
  const failed = !DEMO_MODE && remote.status === 'error'
  const items = DEMO_MODE ? demoItems.slice(0, demoLimit) : remote.items
  const hasMore = DEMO_MODE ? demoLimit < demoItems.length : remote.nextCursor !== null

  const loadMore = async () => {
    if (loadingMore) return
    if (DEMO_MODE) {
      setDemoLimit((current) => current + PAGE_SIZE)
      return
    }
    if (!remote.nextCursor) return
    setLoadingMore(true)
    setLoadMoreFailed(false)
    try {
      const page = await getAnimeUpdates({ cursor: remote.nextCursor, limit: PAGE_SIZE })
      setRemote((current) => {
        const seen = new Set(current.items.map((item) => item.key))
        return {
          status: 'ready',
          items: [
            ...current.items,
            ...page.items.map(animeUpdateFromApi).filter((item) => !seen.has(item.key)),
          ],
          nextCursor: page.nextCursor,
        }
      })
    } catch {
      setLoadMoreFailed(true)
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <div className="page activity-page">
      <header className="simple-head">
        <h1>动态</h1>
      </header>

      {loading ? (
        <div className="activity-status" role="status">
          加载中…
        </div>
      ) : failed ? (
        <div className="activity-status activity-status--error" role="alert">
          <p>动态加载失败，请稍后重试。</p>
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
          <h3>暂无更新</h3>
          <p>有番剧入库并变为可观看后，会出现在这里。</p>
        </div>
      ) : (
        <div className="activity-feed">
          {items.map((item) => (
            <ActivityCard key={item.key} item={item} />
          ))}
        </div>
      )}

      {!loading && !failed && hasMore && (
        <div className="activity-more">
          {loadMoreFailed && (
            <p className="activity-more__error" role="alert">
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
