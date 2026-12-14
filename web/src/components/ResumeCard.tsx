import { Link } from 'react-router-dom'
import { Play } from 'lucide-react'
import type { Anime, ProgressEntry } from '../types'
import { episodeCode, formatRemaining, percent } from '../lib/format'

export function ResumeCard({ anime, progress }: { anime: Anime; progress: ProgressEntry }) {
  const ratio = percent(progress.seconds, progress.duration)
  return (
    <Link to={`/watch/${anime.slug}/${progress.episode}`} className="resume-card">
      <div
        className="resume-card__bg"
        style={{ backgroundImage: `url(${anime.cover})` }}
        aria-hidden="true"
      />
      <div className="resume-card__shade" />
      <div className="resume-card__ghost" aria-hidden="true">
        {String(progress.episode).padStart(2, '0')}
      </div>

      <div className="resume-card__content">
        <span className="resume-card__kicker">
          <span className="resume-card__dot" />
          继续观看 · {episodeCode(progress.episode)}
        </span>
        <h3>{anime.title}</h3>
        <p>
          {formatRemaining(progress.seconds, progress.duration)} · {anime.studio}
        </p>
        <span className="resume-card__cta">
          <Play size={12} fill="currentColor" /> 接着看
        </span>
      </div>

      <span className="resume-card__play">
        <Play size={18} fill="currentColor" />
      </span>

      <div className="resume-card__progress">
        <span style={{ width: `${ratio}%` }} />
      </div>
    </Link>
  )
}
