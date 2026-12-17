import { Link } from 'react-router-dom'
import { Heart, Play, Plus, Star } from 'lucide-react'
import type { Anime } from '../types'
import { useLibrary } from '../context/LibraryContext'
import { useToast } from '../context/ToastContext'
import { cx, episodeLabel, percent, ratingLabel } from '../lib/format'

export function AnimeCard({
  anime,
  className,
  showProgress = true,
}: {
  anime: Anime
  className?: string
  showProgress?: boolean
}) {
  const { isFollowed, toggleFollow, latestProgress, entryFor } = useLibrary()
  const { toast } = useToast()
  const followed = isFollowed(anime.slug)
  const progress = latestProgress(anime.slug)
  const entry = entryFor(anime.slug)
  const ratio =
    entry?.status === 'done' ? 100 : progress ? percent(progress.seconds, progress.duration) : 0

  const badge =
    anime.status === 'airing' ? `更新 ${anime.airedEpisodes}` : `全 ${anime.totalEpisodes} 话`
  const target = `/watch/${anime.slug}/${progress?.episode ?? 1}`

  const onFollow = () => {
    const next = toggleFollow(anime.slug)
    toast(next ? `已将《${anime.title}》加入追番` : `已取消追番《${anime.title}》`)
  }

  return (
    <article className={cx('anime-card', className)}>
      <div className="anime-card__poster">
        <Link className="anime-card__hit" to={target} aria-label={anime.title}>
          <img src={anime.cover} alt={anime.title} loading="lazy" />
        </Link>
        <span className={cx('anime-card__badge', anime.status === 'airing' && 'is-live')}>
          {badge}
        </span>
        <span className="anime-card__rating">
          <Star size={10} fill="currentColor" />
          {ratingLabel(anime.rating)}
        </span>
        {anime.rank && anime.rank <= 500 && <span className="anime-card__rank">#{anime.rank}</span>}

        <div className="anime-card__hover">
          <Link to={target} className="anime-card__play" aria-label="播放">
            <Play size={17} fill="currentColor" />
          </Link>
          <button
            type="button"
            className={cx('anime-card__follow', followed && 'is-followed')}
            onClick={onFollow}
            aria-label={followed ? '取消追番' : '追番'}
          >
            <Heart size={16} fill={followed ? 'currentColor' : 'none'} />
            {!followed && (
              <span className="anime-card__follow-plus" aria-hidden="true">
                <Plus size={9} strokeWidth={2.5} />
              </span>
            )}
          </button>
        </div>

        {showProgress && ratio > 0 && (
          <div className="anime-card__progress">
            <span style={{ width: `${ratio}%` }} />
          </div>
        )}
      </div>

      <div className="anime-card__body">
        <Link to={target} className="anime-card__title" title={anime.title}>
          {anime.title}
        </Link>
        <div className="anime-card__sub">
          <span>{anime.studio}</span>
          <span className="anime-card__dot">·</span>
          <span>{anime.year}</span>
        </div>
        <div className="anime-card__meta">
          <span>{anime.genres.slice(0, 2).join(' / ')}</span>
          {progress && (
            <span className="anime-card__ep">
              {entry?.status === 'done' ? '已看完' : episodeLabel(progress.episode)}
            </span>
          )}
        </div>
      </div>
    </article>
  )
}
