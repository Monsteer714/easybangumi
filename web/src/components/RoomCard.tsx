import { Link } from 'react-router-dom'
import { ArrowUpRight, Radio, Users } from 'lucide-react'
import type { WatchRoom } from '../types'
import { useCatalog } from '../context/CatalogContext'
import { getAnime as getSeedAnime } from '../data/anime'
import { ME } from '../data/mock'
import { DEMO_MODE } from '../lib/runtime'
import { Avatar } from './Avatar'
import { episodeCode, relativeTime } from '../lib/format'

export function RoomCard({
  room,
  animeTitle,
  cover,
}: {
  room: WatchRoom
  animeTitle?: string
  cover?: string | null
}) {
  const { items } = useCatalog()
  const anime =
    items.find((item) => item.slug === room.animeSlug) ??
    (DEMO_MODE ? getSeedAnime(room.animeSlug) : undefined)
  const title = anime?.title ?? animeTitle
  if (!title) return null
  const poster = anime?.cover ?? cover ?? undefined
  const participants =
    room.memberCount === undefined ? [...room.participants, ME] : room.participants
  const members = Array.from(new Map(participants.map((person) => [person.name, person])).values())
  const memberCount = room.memberCount ?? members.length
  return (
    <Link to={`/rooms/${room.id}`} className="room-card">
      <div
        className="room-card__bg"
        style={{ backgroundImage: poster ? `url(${poster})` : undefined }}
      />
      <div className="room-card__shade" />
      {poster && <img className="room-card__poster" src={poster} alt="" />}
      <div className="room-card__top">
        <span className="room-card__live">
          <i /> LIVE
        </span>
        <span className="room-card__tag">{room.tag}</span>
      </div>
      <div className="room-card__body">
        <span className="room-card__anime">
          {title} · {episodeCode(room.episode)}
        </span>
        <h3>{room.name}</h3>
        <div className="room-card__footer">
          <div className="avatar-stack">
            {members.slice(0, 3).map((person) => (
              <Avatar
                key={`${room.id}-${person.name}`}
                name={person.name}
                color={person.color}
                size="sm"
              />
            ))}
          </div>
          <span className="room-card__viewers">
            <Users size={10} /> {memberCount} 人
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
