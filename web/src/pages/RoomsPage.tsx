import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, KeyRound, Plus, Radio, Users, Wifi } from 'lucide-react'
import { Modal } from '../components/Modal'
import { RoomCard } from '../components/RoomCard'
import { Footer } from '../components/Footer'
import { animeList as seedAnimeList } from '../data/anime'
import { useCatalog } from '../context/CatalogContext'
import { ME } from '../data/mock'
import { allRooms, makeRoomCode, saveRoom } from '../lib/rooms'
import { useToast } from '../context/ToastContext'
import { DEMO_MODE } from '../lib/runtime'
import type { Anime, WatchRoom } from '../types'
import { episodeLabel } from '../lib/format'

export function RoomsPage() {
  const rooms = allRooms()
  const { items } = useCatalog()
  const options = items.length > 0 ? items : DEMO_MODE ? seedAnimeList : []
  const findAnime = (slug: string | null | undefined) => options.find((anime) => anime.slug === slug)
  const firstEpisode = (anime: Anime) =>
    anime.episodes.find((episode) => episode.number <= anime.airedEpisodes)?.number ?? 1
  const defaultAnime = options[0]
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [animeSlug, setAnimeSlug] = useState(defaultAnime?.slug ?? '')
  const [episode, setEpisode] = useState(defaultAnime ? firstEpisode(defaultAnime) : 1)
  const [name, setName] = useState(defaultAnime ? `${defaultAnime.title} · 一起看` : '')
  const [code, setCode] = useState('')

  const createParam = params.get('create')

  useEffect(() => {
    if (!createParam) return
    const anime = findAnime(createParam) ?? defaultAnime
    if (!anime) return
    setAnimeSlug(anime.slug)
    setEpisode(Number(params.get('ep')) || firstEpisode(anime))
    setName(`${anime.title} · 一起看`)
    setOpen(true)
  }, [createParam, items])

  const closeModal = () => {
    setOpen(false)
    if (params.has('create')) {
      const next = new URLSearchParams(params)
      next.delete('create')
      next.delete('ep')
      setParams(next, { replace: true })
    }
  }

  const openCreate = () => {
    if (!defaultAnime) return
    setAnimeSlug(defaultAnime.slug)
    setEpisode(firstEpisode(defaultAnime))
    setName(`${defaultAnime.title} · 一起看`)
    setOpen(true)
  }

  const selectedAnime = findAnime(animeSlug) ?? defaultAnime
  const availableEpisodes = selectedAnime
    ? selectedAnime.episodes.filter((item) => item.number <= selectedAnime.airedEpisodes)
    : []

  const changeAnime = (slug: string) => {
    const anime = findAnime(slug)
    if (!anime) return
    setAnimeSlug(anime.slug)
    setEpisode(firstEpisode(anime))
    setName(`${anime.title} · 一起看`)
  }

  const createRoom = () => {
    const anime = findAnime(animeSlug)
    if (!anime) {
      toast('番剧目录为空，暂时无法创建放映室', 'info')
      return
    }
    if (availableEpisodes.length === 0) {
      toast('这部番还没有可播放的集数', 'info')
      return
    }
    const room: WatchRoom = {
      id: `room-${Date.now().toString(36)}`,
      name: name.trim() || `${anime.title} · 一起看`,
      animeSlug: anime.slug,
      episode,
      host: ME,
      participants: [ME],
      code: makeRoomCode(),
      startedAt: Date.now(),
      tag: '私人放映',
      custom: true,
    }
    saveRoom(room)
    setOpen(false)
    toast('放映室已创建，把邀请码发给朋友吧')
    navigate(`/rooms/${room.id}`, { replace: true })
  }

  const joinByCode = () => {
    const target = code.trim().toLowerCase()
    if (!target) return
    const room = rooms.find((item) => item.code.toLowerCase() === target)
    if (!room) {
      toast('没有找到这个房间号，检查一下邀请码', 'info')
      return
    }
    navigate(`/rooms/${room.id}`)
  }

  return (
    <div className="page rooms-page">
      <header className="simple-head rooms-page-head">
        <h1>放映室</h1>
        <div className="rooms-page-head__actions">
          <button
            type="button"
            className="btn btn--primary"
            onClick={openCreate}
            disabled={options.length === 0}
          >
            <Plus size={15} /> 创建放映室
          </button>
          <div className="rooms-join">
            <KeyRound size={14} />
            <input
              value={code}
              placeholder="输入邀请码 EBG-XXXX"
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') joinByCode()
              }}
              aria-label="输入放映室邀请码"
            />
            <button type="button" onClick={joinByCode}>
              加入
            </button>
          </div>
        </div>
      </header>

      <section className="home-section">
        {options.length === 0 && (
          <div className="demo-note">
            <Wifi size={15} />
            <p>番剧目录不可用，暂时不能创建放映室；已有房间仍可通过邀请码加入。</p>
          </div>
        )}
        <div className="section-head">
          <div>
            <h2 className="section-head__title">正在放映</h2>
          </div>
          <button type="button" className="section-link" onClick={openCreate}>
            <Plus size={13} /> 新房间
          </button>
        </div>

        <div className="rooms-grid">
          {rooms.map((room) => (
            <RoomCard key={room.id} room={room} />
          ))}
          <button
            type="button"
            className="rooms-create-tile"
            onClick={openCreate}
            disabled={options.length === 0}
          >
            <span className="rooms-create-tile__icon">
              <Radio size={20} />
            </span>
            <strong>创建放映室</strong>
            <span className="rooms-create-tile__cta">
              <Plus size={13} /> 创建 <ArrowRight size={13} />
            </span>
          </button>
        </div>
      </section>

      <div className="demo-note">
        <Wifi size={15} />
        <p>
          <strong>本地演示：</strong>播放、暂停和进度通过 BroadcastChannel 同步；正式版由 WebSocket 房间服务接管。
        </p>
      </div>

      <Footer />

      <Modal
        open={open}
        onClose={closeModal}
        title="创建放映室"
        subtitle="选择番剧与集数"
        width={520}
      >
        <div className="field">
          <label className="field__label" htmlFor="room-anime">看哪一部？</label>
          <select
            id="room-anime"
            className="select"
            value={animeSlug}
            onChange={(event) => changeAnime(event.target.value)}
          >
            {options.map((anime) => (
              <option key={anime.slug} value={anime.slug}>
                {anime.title}
              </option>
            ))}
          </select>
        </div>
        <div className="field-row">
          <div className="field">
            <label className="field__label" htmlFor="room-episode">从第几话开始</label>
            <select
              id="room-episode"
              className="select"
              value={episode}
              onChange={(event) => setEpisode(Number(event.target.value))}
            >
              {availableEpisodes.map((item) => (
                <option key={item.number} value={item.number}>
                  {episodeLabel(item.number)} · {item.title}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="room-name">房间名</label>
            <input
              id="room-name"
              className="input"
              maxLength={26}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        </div>
        <div className="room-modal-info">
          <Users size={14} />
          <span>创建后会生成一个邀请码，只有拿到邀请码的人可以加入。</span>
        </div>
        <div className="modal__actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={createRoom}
            disabled={availableEpisodes.length === 0}
          >
            <Radio size={14} /> 开始放映
          </button>
        </div>
      </Modal>
    </div>
  )
}
