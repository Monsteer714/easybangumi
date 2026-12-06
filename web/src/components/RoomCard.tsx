import { Link } from 'react-router-dom'
import { ArrowUpRight, Radio, Users } from 'lucide-react'
import type { WatchRoom } from '../types'
import { useCatalog } from '../context/CatalogContext'
import { getAnime as getSeedAnime } from '../data/anime'
import { ME } from '../data/mock'
import { DEMO_MODE } from '../lib/runtime'
import { Avatar } from './Avatar'
import { episodeCode, relativeTime } from '../lib/format'

export function RoomCard({ room }: { room: WatchRoom }) {
  const { items } = useCatalog()
  const anime =
    items.find((item) => item.slug === room.animeSlug) ??
    (DEMO_MODE ? getSeedAnime(room.animeSlug) : undefined)
  if (!anime) return null
  const cover = anime.cover
  const members = Array.from(
    new Map([...room.participants, ME].map((person) => [person.name, person])).values(),
  )
  return (
    <Link to={`/rooms/${room.id}`} className="room-card">
      <div className="room-card__bg" style={{ backgroundImage: cover ? `url(${cover})` : undefined }} />
      <div className="room-card__shade" />
      {cover && <img className="room-card__poster" src={cover} alt="" />}
      <div className="room-card__top">
        <span className="room-card__live">
          <i /> LIVE
        </span>
        <span className="room-card__tag">{room.tag}</span>
      </div>
      <div className="room-card__body">
        <span className="room-card__anime">
          {anime?.title} · {episodeCode(room.episode)}
        </span>
        <h3>{room.name}</h3>
        <div className="room-card__footer">
          <div className="avatar-stack">
            {members.slice(0, 3).map((person) => (
              <Avatar key={`${room.id}-${person.name}`} name={person.name} color={person.color} size="sm" />
            ))}
          </div>
          <span className="room-card__viewers">
            <Users size={10} /> {members.length} 人
          </span>
          <span className="room-card__time">{relativeTime(room.startedAt)}</span>
          <span className="room-card__join">
            加入 <ArrowUpRight size={12} />
          </span>
        </div>
      </div>
      <span className="room-card__sync">
        <Radio size={10} /> 同步中
      </span>
    </Link>
  )
}
