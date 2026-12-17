import { Navigate, useLocation, useParams } from 'react-router-dom'
import { useLibrary } from '../context/LibraryContext'

export function BrowseRedirect() {
  const location = useLocation()
  return <Navigate to={{ pathname: '/index', search: location.search }} replace />
}

export function AnimeRedirect() {
  const { slug = '' } = useParams()
  const { latestProgress, libraryReady } = useLibrary()
  if (!libraryReady) {
    return (
      <div className="page">
        <div className="empty-state" role="status">
          <h3>正在打开播放页…</h3>
          <p>正在读取观看记录。</p>
        </div>
      </div>
    )
  }
  const progress = slug ? latestProgress(slug) : undefined
  const episode = progress?.episode && progress.episode > 0 ? progress.episode : 1
  return <Navigate to={`/watch/${encodeURIComponent(slug)}/${episode}`} replace />
}
