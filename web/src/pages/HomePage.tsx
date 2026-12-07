import { Link } from 'react-router-dom'
import { ArrowRight, Radio, Users } from 'lucide-react'
import { AnimeCard } from '../components/AnimeCard'
import { ResumeCard } from '../components/ResumeCard'
import { RoomCard } from '../components/RoomCard'
import { Footer } from '../components/Footer'
import { initialRooms } from '../data/mock'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'
import { DEMO_MODE } from '../lib/runtime'
import { todayWeekday, weekdayLabel } from '../lib/format'

export function HomePage() {
  const { entries, latestProgress } = useLibrary()
  const { items } = useCatalog()
  const animeBySlug = new Map(items.map((anime) => [anime.slug, anime]))
  const airing = items
    .filter((anime) => anime.status === 'airing')
    .sort((a, b) => (a.weekday ?? 8) - (b.weekday ?? 8))
  const todayShows = items.filter(
    (anime) => anime.weekday === todayWeekday() && anime.status === 'airing',
  )

  const resume = entries
    .filter((entry) => entry.status === 'watching')
    .flatMap((entry) => {
      const anime = animeBySlug.get(entry.slug)
      const progress = latestProgress(entry.slug)
      if (!anime || !progress || progress.duration <= 0) return []
      if (progress.seconds / progress.duration >= 0.95) return []
      return [{ anime, progress }]
    })
    .sort((a, b) => b.progress.updatedAt - a.progress.updatedAt)
    .slice(0, 4)

  return (
    <div className="page home-page">
      <section className="home-section">
        <div className="section-head">
          <div>
            <h2 className="section-head__title">继续观看</h2>
          </div>
          <Link to="/library" className="section-link">
            全部追番 <ArrowRight size={13} />
          </Link>
        </div>
        <div className="resume-grid">
          {resume.map(({ anime, progress }) => (
            <ResumeCard key={anime.slug} anime={anime} progress={progress} />
          ))}
        </div>
      </section>

      <section className="home-section">
        <div className="section-head">
          <div>
            <h2 className="section-head__title">本季新番</h2>
            <p className="section-head__sub">
              今天 {weekdayLabel(todayWeekday())} ·{' '}
              {todayShows.length
                ? todayShows.map((a) => a.title).join('、')
                : '没有更新'}
            </p>
          </div>
          <Link to="/browse?status=airing" className="section-link">
            查看全部 {airing.length} 部 <ArrowRight size={13} />
          </Link>
        </div>
        <div className="anime-grid anime-grid--six">
          {airing.slice(0, 6).map((anime) => (
            <AnimeCard key={anime.slug} anime={anime} />
          ))}
        </div>
      </section>

      <section className="home-section">
        <div className="section-head">
          <div>
            <h2 className="section-head__title">放映室</h2>
            <p className="section-head__sub">
              {DEMO_MODE ? '本地 BroadcastChannel 演示' : 'Socket.IO 实时同步'}
            </p>
          </div>
          <Link to="/rooms" className="section-link">
            全部放映室 <ArrowRight size={13} />
          </Link>
        </div>
        <div className="home-rooms">
          {DEMO_MODE &&
            initialRooms.slice(0, 2).map((room) => <RoomCard key={room.id} room={room} />)}
          <Link to="/rooms?create=1" className="room-create-card">
            <span className="room-create-card__icon">
              <Radio size={20} />
            </span>
            <h3>创建放映室</h3>
            <p>选择番剧与集数</p>
            <span className="room-create-card__cta">
              <Users size={13} /> 创建 <ArrowRight size={13} />
            </span>
            <span className="room-create-card__glow" />
          </Link>
        </div>
      </section>

      <Footer />
    </div>
  )
}
