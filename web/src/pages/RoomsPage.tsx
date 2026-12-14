import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, KeyRound, LogIn, Plus, Radio, Users, Wifi } from 'lucide-react'
import { Modal } from '../components/Modal'
import { RoomCard } from '../components/RoomCard'
import { Footer } from '../components/Footer'
import { animeList as seedAnimeList } from '../data/anime'
import { useCatalog } from '../context/CatalogContext'
import { ME } from '../data/mock'
import { allRooms, makeRoomCode, mapApiRoomSummary, saveRoom } from '../lib/rooms'
import { useToast } from '../context/ToastContext'
import { DEMO_MODE } from '../lib/runtime'
import type { Anime, WatchRoom } from '../types'
import { episodeLabel } from '../lib/format'
import { getAnime } from '../api/catalog'
import { ApiError } from '../api/client'
import {
  createRoom as createRoomRequest,
  getRoom as getRoomSnapshot,
  listRooms,
} from '../api/rooms'
import type { ApiRoomSummary } from '../api/types'
import { useAuth } from '../context/AuthContext'

const REQUEST_TIMEOUT_MS = 10_000

type RoomListStatus = 'loading' | 'ready' | 'error'

interface RoomForm {
  animeSlug: string
  episode: number
  name: string
}

interface RoomListState {
  key: string
  rooms: ApiRoomSummary[]
  status: RoomListStatus
  error: string | null
}

function firstEpisode(anime: Anime): number {
  return anime.episodes.find((episode) => episode.number <= anime.airedEpisodes)?.number ?? 1
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof DOMException && error.name === 'AbortError') return '请求超时，请稍后重试'
  return fallback
}

export function RoomsPage() {
  const { items } = useCatalog()
  const { status: authStatus, refresh: refreshAuth } = useAuth()
  const options = useMemo(
    () => (items.length > 0 ? items : DEMO_MODE ? seedAnimeList : []),
    [items],
  )
  const defaultAnime = options[0]
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<RoomForm>(() => ({
    animeSlug: defaultAnime?.slug ?? '',
    episode: defaultAnime ? firstEpisode(defaultAnime) : 1,
    name: defaultAnime ? `${defaultAnime.title} · 一起看` : '',
  }))
  const [createSync, setCreateSync] = useState('')
  const [code, setCode] = useState('')
  const [roomList, setRoomList] = useState<RoomListState | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [creating, setCreating] = useState(false)
  const [joining, setJoining] = useState(false)

  const { animeSlug, episode, name } = form
  const listKey = `${authStatus}:${reloadToken}`
  const matchedRoomList = roomList?.key === listKey ? roomList : null
  const apiRooms = matchedRoomList?.rooms ?? []
  const listStatus: RoomListStatus = matchedRoomList?.status ?? 'loading'
  const listError = matchedRoomList?.error ?? null
  const rooms = DEMO_MODE ? allRooms() : []
  const findAnime = (slug: string | null | undefined) =>
    options.find((anime) => anime.slug === slug)

  const createParam = params.get('create')
  const createEpisodeParam = params.get('ep') ?? ''
  const createAnime = createParam ? (findAnime(createParam) ?? defaultAnime) : undefined
  const createSyncKey =
    createParam && createAnime
      ? `${createParam}\u0000${createAnime.slug}\u0000${createAnime.title}\u0000${createEpisodeParam}`
      : ''

  let syncedForm = form
  let shouldOpen = false
  if (createSyncKey && createSync !== createSyncKey && createAnime) {
    syncedForm = {
      animeSlug: createAnime.slug,
      episode: Number(createEpisodeParam) || firstEpisode(createAnime),
      name: `${createAnime.title} · 一起看`,
    }
    shouldOpen = true
  }
  // The catalog can resolve after the first render; keep the picker in sync
  // with the first available anime instead of leaving an empty selection.
  if (options.length > 0 && !options.some((anime) => anime.slug === syncedForm.animeSlug)) {
    const fallback = options[0]
    if (fallback) {
      syncedForm = {
        animeSlug: fallback.slug,
        episode: firstEpisode(fallback),
        name: `${fallback.title} · 一起看`,
      }
    }
  }
  if (createSyncKey !== createSync) setCreateSync(createSyncKey)
  if (syncedForm !== form) setForm(syncedForm)
  if (shouldOpen) setOpen(true)

  useEffect(() => {
    if (DEMO_MODE) return
    if (authStatus !== 'authenticated') return
    const key = `${authStatus}:${reloadToken}`
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    listRooms(controller.signal)
      .then((result) => {
        if (!active) return
        setRoomList({ key, rooms: result, status: 'ready', error: null })
      })
      .catch((error: unknown) => {
        if (!active) return
        if (error instanceof ApiError && error.status === 401) {
          void refreshAuth()
          setRoomList({ key, rooms: [], status: 'error', error: null })
          return
        }
        setRoomList({
          key,
          rooms: [],
          status: 'error',
          error: errorMessage(error, '无法连接放映室服务，请稍后重试'),
        })
      })
      .finally(() => {
        window.clearTimeout(timer)
      })
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [authStatus, refreshAuth, reloadToken])

  if (!DEMO_MODE && authStatus === 'loading') {
    return (
      <div className="page rooms-page">
        <header className="simple-head rooms-page-head">
          <h1>放映室</h1>
        </header>
        <div className="empty-state" role="status">
          <Radio size={24} />
          <h3>正在加载放映室…</h3>
          <p>正在确认登录状态。</p>
        </div>
        <Footer />
      </div>
    )
  }

  if (!DEMO_MODE && authStatus !== 'authenticated') {
    return (
      <div className="page rooms-page">
        <header className="simple-head rooms-page-head">
          <h1>放映室</h1>
        </header>
        <div className="empty-state panel">
          <LogIn size={26} />
          <h3>登录后加入放映室</h3>
          <p>
            {authStatus === 'unavailable'
              ? '暂时无法连接 API，请确认后端已启动后登录再试。'
              : '放映室列表、创建与邀请码加入都需要登录。'}
          </p>
          <Link to="/login?from=/rooms" className="btn btn--primary btn--sm">
            去登录
          </Link>
        </div>
        <Footer />
      </div>
    )
  }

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
    setForm({
      animeSlug: defaultAnime.slug,
      episode: firstEpisode(defaultAnime),
      name: `${defaultAnime.title} · 一起看`,
    })
    setOpen(true)
  }

  const selectedAnime = findAnime(animeSlug) ?? defaultAnime
  const availableEpisodes = selectedAnime
    ? selectedAnime.episodes.filter((item) => item.number <= selectedAnime.airedEpisodes)
    : []

  const changeAnime = (slug: string) => {
    const anime = findAnime(slug)
    if (!anime) return
    setForm({
      animeSlug: anime.slug,
      episode: firstEpisode(anime),
      name: `${anime.title} · 一起看`,
    })
  }

  const createRoom = async () => {
    const anime = findAnime(animeSlug) ?? defaultAnime
    if (!anime) {
      toast('番剧目录为空，暂时无法创建放映室', 'info')
      return
    }
    if (availableEpisodes.length === 0) {
      toast('这部番还没有可播放的集数', 'info')
      return
    }

    if (!DEMO_MODE) {
      if (creating) return
      setCreating(true)
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      try {
        const detail = await getAnime(anime.slug, controller.signal)
        const apiEpisode = detail.episodes.find((item) => item.number === episode)
        if (!apiEpisode) {
          toast('这一集还没有入库，换一集再试试', 'info')
          return
        }
        const snapshot = await createRoomRequest(
          {
            episodeId: apiEpisode.id,
            name: name.trim() || `${anime.title} · 一起看`,
          },
          controller.signal,
        )
        setOpen(false)
        toast('放映室已创建，把邀请码发给朋友吧')
        navigate(`/rooms/${snapshot.room.id}`, { replace: true })
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          void refreshAuth()
          toast('登录状态已失效，请重新登录', 'info')
        } else {
          toast(errorMessage(error, '创建放映室失败，请稍后重试'), 'info')
        }
      } finally {
        window.clearTimeout(timer)
        setCreating(false)
      }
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

  const joinByCode = async () => {
    const value = code.trim()
    if (!value) return

    if (!DEMO_MODE) {
      if (joining) return
      setJoining(true)
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      try {
        const snapshot = await getRoomSnapshot(value, controller.signal)
        if (snapshot.room.status === 'CLOSED') {
          toast('这个放映室已经散场了', 'info')
          return
        }
        navigate(`/rooms/${snapshot.room.id}`)
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          void refreshAuth()
          toast('登录状态已失效，请重新登录', 'info')
        } else if (error instanceof ApiError && error.status === 404) {
          toast('没有找到这个房间号，检查一下邀请码', 'info')
        } else {
          toast(errorMessage(error, '加入放映室失败，请稍后重试'), 'info')
        }
      } finally {
        window.clearTimeout(timer)
        setJoining(false)
      }
      return
    }

    const target = value.toLowerCase()
    const room = rooms.find((item) => item.code.toLowerCase() === target)
    if (!room) {
      toast('没有找到这个房间号，检查一下邀请码', 'info')
      return
    }
    navigate(`/rooms/${room.id}`)
  }

  const createTile = (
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
  )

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
                if (event.key === 'Enter') void joinByCode()
              }}
              aria-label="输入放映室邀请码"
            />
            <button type="button" onClick={() => void joinByCode()} disabled={joining}>
              {joining ? '加入中…' : '加入'}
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

        {DEMO_MODE ? (
          <div className="rooms-grid">
            {rooms.map((room) => (
              <RoomCard key={room.id} room={room} />
            ))}
            {createTile}
          </div>
        ) : listStatus === 'loading' ? (
          <div className="empty-state" role="status">
            <Radio size={24} />
            <h3>正在加载放映室…</h3>
            <p>正在从服务器读取正在放映的房间。</p>
          </div>
        ) : listStatus === 'error' ? (
          <div className="empty-state" role="alert">
            <Wifi size={24} />
            <h3>放映室列表加载失败</h3>
            <p>{listError ?? '请稍后重试。'}</p>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setReloadToken((value) => value + 1)}
            >
              重试
            </button>
          </div>
        ) : apiRooms.length === 0 ? (
          <div className="empty-state">
            <Radio size={24} />
            <h3>还没有正在放映的房间</h3>
            <p>创建一间放映室，把邀请码发给朋友，就能一起看。</p>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={openCreate}
              disabled={options.length === 0}
            >
              <Plus size={14} /> 创建放映室
            </button>
          </div>
        ) : (
          <div className="rooms-grid">
            {apiRooms.map((room) => (
              <RoomCard
                key={room.id}
                room={mapApiRoomSummary(room)}
                animeTitle={room.episode.anime.titleCn || room.episode.anime.titleJa}
                cover={room.episode.anime.coverPath}
              />
            ))}
            {createTile}
          </div>
        )}
      </section>

      {DEMO_MODE && (
        <div className="demo-note">
          <Wifi size={15} />
          <p>
            <strong>本地演示：</strong>播放、暂停和进度通过 BroadcastChannel 同步；正式版由
            WebSocket 房间服务接管。
          </p>
        </div>
      )}

      <Footer />

      <Modal
        open={open}
        onClose={closeModal}
        title="创建放映室"
        subtitle="选择番剧与集数"
        width={520}
      >
        <div className="field">
          <label className="field__label" htmlFor="room-anime">
            看哪一部？
          </label>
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
            <label className="field__label" htmlFor="room-episode">
              从第几话开始
            </label>
            <select
              id="room-episode"
              className="select"
              value={episode}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, episode: Number(event.target.value) }))
              }
            >
              {availableEpisodes.map((item) => (
                <option key={item.number} value={item.number}>
                  {episodeLabel(item.number)}
                  {item.title ? ` · ${item.title}` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="room-name">
              房间名
            </label>
            <input
              id="room-name"
              className="input"
              maxLength={26}
              value={name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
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
            onClick={() => void createRoom()}
            disabled={availableEpisodes.length === 0 || creating}
          >
            {creating ? (
              '创建中…'
            ) : (
              <>
                <Radio size={14} /> 开始放映
              </>
            )}
          </button>
        </div>
      </Modal>
    </div>
  )
}
