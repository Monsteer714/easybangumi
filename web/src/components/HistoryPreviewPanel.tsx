import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client'
import { getProgressHistory } from '../api/library'
import { useAuth } from '../context/AuthContext'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'
import { episodeLabel } from '../lib/format'
import {
  groupHistoryForPreview,
  historyItemFromApi,
  historyPreviewTime,
  localHistoryItems,
  type HistoryItemView,
} from '../lib/history'

const PREVIEW_LIMIT = 6

interface PreviewState {
  status: 'loading' | 'ready' | 'error'
  items: HistoryItemView[]
}

export function HistoryPreviewPanel() {
  const { status: authStatus, refresh } = useAuth()
  const { progress } = useLibrary()
  const { items: catalogItems } = useCatalog()
  const [remote, setRemote] = useState<PreviewState>({ status: 'loading', items: [] })

  useEffect(() => {
    if (authStatus !== 'authenticated') return
    const controller = new AbortController()
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setRemote({ status: 'loading', items: [] })
      getProgressHistory({ limit: PREVIEW_LIMIT }, controller.signal)
        .then((page) => {
          if (!active || controller.signal.aborted) return
          setRemote({ status: 'ready', items: page.items.map(historyItemFromApi) })
        })
        .catch((error: unknown) => {
          if (!active || controller.signal.aborted) return
          if (error instanceof ApiError && error.status === 401) void refresh()
          setRemote({ status: 'error', items: [] })
        })
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [authStatus, refresh])

  const localItems = useMemo(() => {
    const animeBySlug = new Map(catalogItems.map((anime) => [anime.slug, anime]))
    return localHistoryItems(progress, animeBySlug).slice(0, PREVIEW_LIMIT)
  }, [progress, catalogItems])

  const loading =
    authStatus === 'loading' || (authStatus === 'authenticated' && remote.status === 'loading')
  const failed = authStatus === 'authenticated' && remote.status === 'error'
  const items = authStatus === 'authenticated' ? remote.items : localItems
  const groups = useMemo(() => groupHistoryForPreview(items), [items])

  return (
    <div className="bh-panel__inner">
      {loading ? (
        <p className="bh-panel__empty">加载中…</p>
      ) : failed ? (
        <p className="bh-panel__empty" role="alert">
          加载失败，请稍后重试
        </p>
      ) : items.length === 0 ? (
        <p className="bh-panel__empty">暂无观看历史</p>
      ) : (
        groups.map((group) => (
          <div className="bh-panel__group" key={group.key}>
            <p className="bh-panel__group-title">{group.label}</p>
            {group.items.map((item) => (
              <Link
                key={item.episodeId}
                to={`/watch/${item.slug}/${item.episodeNumber}`}
                className="bh-panel__row"
              >
                {item.cover ? (
                  <img className="bh-panel__thumb" src={item.cover} alt="" loading="lazy" />
                ) : (
                  <span className="bh-panel__thumb bh-panel__thumb--fallback" aria-hidden="true">
                    {item.title.slice(0, 1)}
                  </span>
                )}
                <span className="bh-panel__body">
                  <strong>{item.title}</strong>
                  <small>
                    {episodeLabel(item.episodeNumber)} · {historyPreviewTime(item.updatedAt)}
                  </small>
                </span>
              </Link>
            ))}
          </div>
        ))
      )}
      <Link to="/history" className="bh-panel__all">
        查看全部观看历史
      </Link>
    </div>
  )
}
