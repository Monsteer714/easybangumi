import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { getAnimeUpdates } from '../api/catalog'
import { demoAnimeUpdates } from '../data/demoUpdates'
import { animeUpdateFromApi, type AnimeUpdateView } from '../lib/activity'
import { episodeLabel, relativeTime } from '../lib/format'
import { DEMO_MODE } from '../lib/runtime'

const PREVIEW_LIMIT = 6

interface PreviewState {
  status: 'loading' | 'ready' | 'error'
  items: AnimeUpdateView[]
}

export function ActivityPreviewPanel() {
  const demoItems = useMemo(() => (DEMO_MODE ? demoAnimeUpdates().slice(0, PREVIEW_LIMIT) : []), [])
  const [remote, setRemote] = useState<PreviewState>({ status: 'loading', items: [] })

  useEffect(() => {
    if (DEMO_MODE) return
    const controller = new AbortController()
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setRemote({ status: 'loading', items: [] })
      getAnimeUpdates({ limit: PREVIEW_LIMIT }, { signal: controller.signal })
        .then((page) => {
          if (!active || controller.signal.aborted) return
          setRemote({ status: 'ready', items: page.items.map(animeUpdateFromApi) })
        })
        .catch(() => {
          if (!active || controller.signal.aborted) return
          setRemote({ status: 'error', items: [] })
        })
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [])

  const status = DEMO_MODE ? 'ready' : remote.status
  const items = DEMO_MODE ? demoItems : remote.items

  return (
    <div className="bh-panel__inner">
      {status === 'loading' ? (
        <p className="bh-panel__empty">加载中…</p>
      ) : status === 'error' ? (
        <p className="bh-panel__empty" role="alert">
          加载失败，请稍后重试
        </p>
      ) : items.length === 0 ? (
        <p className="bh-panel__empty">暂无动态</p>
      ) : (
        items.map((item) => (
          <Link
            key={item.key}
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
                更新至 {episodeLabel(item.episodeNumber)} · {relativeTime(item.readyAt)}
              </small>
            </span>
          </Link>
        ))
      )}
      <Link to="/activity" className="bh-panel__all">
        查看全部动态
      </Link>
    </div>
  )
}
