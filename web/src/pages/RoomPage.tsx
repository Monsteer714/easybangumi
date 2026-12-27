import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  Check,
  Clock3,
  Copy,
  Crown,
  Link2,
  Lock,
  MessageSquare,
  Play,
  Radio,
  Send,
  ShieldCheck,
  Users,
  Wifi,
} from 'lucide-react'
import { VideoPlayer, type VideoPlayerHandle } from '../components/player/VideoPlayer'
import { Avatar } from '../components/Avatar'
import { getAnime as getSeedAnime, isEpisodeAvailable } from '../data/anime'
import { useCatalog } from '../context/CatalogContext'
import { useAuth, type AuthStatus } from '../context/AuthContext'
import { initialChat, ME } from '../data/mock'
import { getRoom } from '../lib/rooms'
import { getPlaybackByEpisode } from '../api/playback'
import { getAnime as fetchAnimeDetail } from '../api/catalog'
import { joinRoom } from '../api/rooms'
import { saveProgress as saveProgressApi } from '../api/library'
import { ApiError } from '../api/client'
import { useRoomSync, type RemoteEpisodeEvent } from '../lib/useRoomSync'
import { useRoomSocketSync } from '../lib/useRoomSocketSync'
import { roomUserColor } from '../lib/room-colors'
import { readStorage, writeStorage } from '../lib/storage'
import { useToast } from '../context/ToastContext'
import { useLibrary } from '../context/LibraryContext'
import { DEMO_HLS, DEMO_MP4 } from '../lib/media'
import { DEMO_MODE } from '../lib/runtime'
import type {
  ApiAnimeDetail,
  ApiEpisodeSummary,
  ApiPlaybackReady,
  ApiRoomSnapshot,
  ApiUser,
} from '../api/types'
import type { ChatMessage } from '../types'
import { cx, episodeLabel, relativeTime, shortDate } from '../lib/format'

const ROLE_LABEL: Record<string, string> = {
  connecting: '正在连接同步',
  host: '房主 · 时间轴基准',
  'co-host': '联合主持',
  guest: '同步访客',
  offline: '已断开',
  solo: '单机演示',
}

export function RoomPage() {
  const { roomId } = useParams()
  if (!DEMO_MODE) return <ApiRoomPage roomId={roomId} />
  const room = getRoom(roomId)

  if (!room) {
    return (
      <div className="page">
        <div className="empty-state">
          <h3>放映室不存在或已经散场</h3>
          <p>向房主要一个新的邀请码，或者自己开一间。</p>
          <Link to="/rooms" className="btn btn--primary btn--sm">
            回到放映室
          </Link>
        </div>
      </div>
    )
  }

  return <RoomContent key={room.id} room={room} />
}

function RoomContent({ room }: { room: NonNullable<ReturnType<typeof getRoom>> }) {
  const { items } = useCatalog()
  const anime =
    items.find((item) => item.slug === room.animeSlug) ??
    (DEMO_MODE ? getSeedAnime(room.animeSlug) : undefined)
  const { toast } = useToast()
  const { saveProgress } = useLibrary()
  const playerRef = useRef<VideoPlayerHandle>(null)
  const chatListRef = useRef<HTMLDivElement>(null)
  const playingRef = useRef(false)
  const switchingRef = useRef(false)
  const switchingTimerRef = useRef<number | null>(null)
  const [chatText, setChatText] = useState('')
  const [currentEpisodeNumber, setCurrentEpisodeNumber] = useState(() => {
    const saved = readStorage<number | null>(`fanyu.room.episode.${room.id}`, null)
    if (typeof saved === 'number' && anime?.episodes.some((item) => item.number === saved)) {
      return saved
    }
    return room.episode
  })
  const [autoPlayEpisode, setAutoPlayEpisode] = useState<number | null>(null)

  const [seedMessages] = useState<ChatMessage[]>(() => {
    if (!room.custom) return initialChat
    return [
      {
        id: `welcome-${room.id}`,
        author: '系统',
        color: '#8d94a6',
        text: '放映室已创建。把邀请码发给朋友，打开另一个标签页就能测试同步。',
        time: Date.now(),
      },
    ]
  })

  const [openedAt] = useState(() => Date.now())
  const elapsedRaw = (openedAt - room.startedAt) / 60_000
  const elapsedMinutes = Math.max(1, Math.round(elapsedRaw))
  const roomStartTime = room.custom ? 0 : Math.min(elapsedMinutes * 60, 600)
  const [episodeStartTime, setEpisodeStartTime] = useState(roomStartTime)

  const applyEpisodeState = (targetNumber: number) => {
    if (!anime) return
    const target = anime.episodes.find((item) => item.number === targetNumber)
    if (!target) return
    const available = isEpisodeAvailable(anime, targetNumber)
    switchingRef.current = true
    if (switchingTimerRef.current) window.clearTimeout(switchingTimerRef.current)
    switchingTimerRef.current = window.setTimeout(() => {
      switchingRef.current = false
      switchingTimerRef.current = null
    }, 100)
    setCurrentEpisodeNumber(targetNumber)
    setEpisodeStartTime(0)
    setAutoPlayEpisode(targetNumber)
    playingRef.current = true
    writeStorage(`fanyu.room.episode.${room.id}`, targetNumber)
    const player = playerRef.current
    if (available && player) {
      player.seek(0)
      player.play()
    }
  }

  const sync = useRoomSync(room.id, playerRef, seedMessages, (event: RemoteEpisodeEvent) => {
    applyEpisodeState(event.episode)
  })

  const members = Array.from(
    new Map([room.host, ...room.participants, ME].map((person) => [person.name, person])).values(),
  )

  useEffect(() => {
    const list = chatListRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
  }, [sync.messages.length])

  useEffect(
    () => () => {
      if (switchingTimerRef.current) window.clearTimeout(switchingTimerRef.current)
    },
    [],
  )

  if (!anime) {
    return (
      <div className="page">
        <div className="empty-state">
          <h3>这场放映的片源不见了</h3>
          <p>番剧可能已经被移出媒体库。</p>
          <Link to="/rooms" className="btn btn--ghost btn--sm">
            返回放映室
          </Link>
        </div>
      </div>
    )
  }

  const episode =
    anime.episodes.find((item) => item.number === currentEpisodeNumber) ??
    anime.episodes.find((item) => item.number === room.episode) ??
    anime.episodes[0]
  if (!episode) {
    return (
      <div className="page">
        <Link to="/rooms" className="back-link">
          <ArrowLeft size={14} /> 返回放映室
        </Link>
        <div className="empty-state">
          <h3>这一集还没有可播放的集数</h3>
          <p>后端目录还没有返回分集信息，先回番剧索引看看。</p>
          <Link to="/index" className="btn btn--ghost btn--sm">
            浏览番剧索引
          </Link>
        </div>
      </div>
    )
  }

  const canSwitchDemo = sync.role === 'host' || sync.role === 'solo'
  const switchDemoEpisode = (targetNumber: number) => {
    if (targetNumber === episode.number) return
    if (!canSwitchDemo) {
      toast('只有房主或联合主持可以切换集数', 'info')
      return
    }
    sync.notifyEpisode(targetNumber, true)
    applyEpisodeState(targetNumber)
  }

  const invitation = `${window.location.origin}/rooms/${room.id} 邀请码 ${room.code}`

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(invitation)
      toast('邀请码和链接已复制')
    } catch {
      toast('复制失败，请手动复制邀请码', 'info')
    }
  }

  const sendChat = () => {
    if (!chatText.trim()) return
    sync.sendChat(chatText)
    setChatText('')
  }

  return (
    <div className="page room-page watch-page">
      <div className="room-topbar">
        <Link to="/rooms" className="back-link">
          <ArrowLeft size={14} /> 所有放映室
        </Link>
        <div className="room-topbar__right">
          <span className="room-topbar__code">
            ROOM · {room.code}
            <button type="button" onClick={() => void copyInvite()} aria-label="复制邀请码">
              <Copy size={11} />
            </button>
          </span>
          <Link to={`/watch/${anime.slug}/${episode.number}`} className="room-topbar__link">
            普通播放页
          </Link>
        </div>
      </div>

      <div className="room-title-row">
        <div className="room-title-row__main">
          <div className="eyebrow">Live room · 开场于 {relativeTime(room.startedAt)}</div>
          <h1>{room.name}</h1>
          <p>
            {anime.title} · {episodeLabel(episode.number)}「{episode.title}」 · 房主{' '}
            {room.host.name}
          </p>
        </div>
        <div className="room-title-row__actions">
          <span className={cx('room-sync-chip', sync.role === 'host' && 'is-host')}>
            <i />
            {ROLE_LABEL[sync.role]}
            {sync.role === 'guest' && <em>{sync.latency} ms</em>}
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void copyInvite()}
          >
            <Link2 size={13} /> 邀请朋友
          </button>
        </div>
      </div>

      <div className="watch-layout">
        <main className="watch-main">
          <div className="room-player">
            {isEpisodeAvailable(anime, episode.number) ? (
              <VideoPlayer
                ref={playerRef}
                src={DEMO_HLS}
                fallbackSrc={DEMO_MP4}
                poster={anime.cover}
                title={`${anime.title} · ${episodeLabel(episode.number)}`}
                startTime={episodeStartTime}
                autoPlay={autoPlayEpisode === episode.number}
                showPoster={autoPlayEpisode === null}
                hideResumeHint
                sourceLabel="ROOM SYNC · HLS"
                syncBadge={
                  <span className="player-sync-badge">
                    <span
                      className={cx('sync-dot', sync.role === 'host' ? 'is-host' : 'is-live')}
                    />
                    {sync.role === 'host' ? '你的时间轴是基准' : `同步延迟 ${sync.latency}ms`}
                  </span>
                }
                danmakuEnabled={false}
                onPlay={() => {
                  playingRef.current = true
                  if (switchingRef.current) return
                  if (!sync.isApplying()) sync.notifyPlay()
                }}
                onPause={() => {
                  if (switchingRef.current) return
                  playingRef.current = false
                  if (!sync.isApplying()) sync.notifyPause()
                }}
                onSeeked={(time) => {
                  if (switchingRef.current) return
                  if (!sync.isApplying()) sync.notifySeek(time)
                }}
                onProgress={(seconds, duration) =>
                  saveProgress(anime.slug, episode.number, seconds, duration, anime)
                }
              />
            ) : (
              <div className="player-gate panel" role="status">
                <span className="player-gate__icon">
                  <Radio size={24} />
                </span>
                <span className="eyebrow">Room playback</span>
                <h3>这一集尚未播出</h3>
                <p>等待播出后即可在放映室同步观看。</p>
                <div className="player-gate__actions">
                  <Link
                    to={`/watch/${anime.slug}/${episode.number}`}
                    className="btn btn--primary btn--sm"
                  >
                    去普通播放页
                  </Link>
                </div>
              </div>
            )}
          </div>

          <div className="room-underbar">
            <div className="room-underbar__people">
              <div className="avatar-stack">
                {members.slice(0, 4).map((person) => (
                  <Avatar key={person.name} name={person.name} color={person.color} size="sm" />
                ))}
              </div>
              <div>
                <strong>{members.length} 人正在看</strong>
                <span>{members.map((person) => person.name).join('、')}</span>
              </div>
            </div>
            <div className="room-underbar__now">
              <Clock3 size={12} />
              <span>
                {elapsedRaw < 1 ? '刚刚开场' : `已放映 ${elapsedMinutes} 分钟`} · 片长约{' '}
                {Math.round(episode.duration / 60)} 分钟
              </span>
            </div>
            <button
              type="button"
              className="room-underbar__invite"
              onClick={() => void copyInvite()}
            >
              <Copy size={12} /> {room.code}
            </button>
          </div>

          <div className="room-notice">
            <Wifi size={14} />
            <p>
              <strong>本地演示：</strong>播放、暂停、切集与进度通过 BroadcastChannel 同步；正式版由
              WebSocket 房间服务接管。
            </p>
          </div>
        </main>

        <aside className="watch-aside">
          <RoomEpisodeList
            episodes={anime.episodes.map((item) => ({
              number: item.number,
              title: item.title,
              airDate: item.airDate,
            }))}
            current={episode.number}
            airedEpisodes={anime.airedEpisodes}
            totalEpisodes={Math.max(
              anime.totalEpisodes || 0,
              anime.airedEpisodes,
              anime.episodes.length,
            )}
            onSelect={(item) => switchDemoEpisode(item.number)}
          />
          <div className="room-chat">
            <div className="room-chat__head">
              <div>
                <span className="eyebrow">Live chat</span>
                <h2>
                  <MessageSquare size={15} /> 放映室聊天
                </h2>
              </div>
              <span className="room-chat__online">
                <i /> {members.length}
              </span>
            </div>

            <div className="room-chat__pinned">
              <SparklePin />
              <span>
                本房间固定播放 <strong>{episodeLabel(episode.number)}</strong>，剧透请自觉折叠。
              </span>
            </div>

            <div className="room-chat__list" ref={chatListRef}>
              {sync.messages.map((message) => (
                <div
                  key={message.id}
                  className={cx(
                    'chat-message',
                    message.author === '系统' && 'is-system',
                    message.self && 'is-self',
                  )}
                >
                  {message.author !== '系统' && (
                    <Avatar name={message.author} color={message.color} size="sm" />
                  )}
                  <div className="chat-message__body">
                    <div className="chat-message__top">
                      <strong>{message.author === '阿屿' ? '你' : message.author}</strong>
                      <span>{relativeTime(message.time)}</span>
                    </div>
                    <p>{message.text}</p>
                  </div>
                </div>
              ))}
            </div>

            <form
              className="room-chat__form"
              onSubmit={(event) => {
                event.preventDefault()
                sendChat()
              }}
            >
              <input
                value={chatText}
                maxLength={200}
                placeholder="说点什么，别剧透…"
                onChange={(event) => setChatText(event.target.value)}
                aria-label="发送聊天消息"
              />
              <button type="submit" aria-label="发送" disabled={!chatText.trim()}>
                <Send size={15} />
              </button>
            </form>
          </div>
        </aside>
      </div>

      <div className="room-info-grid">
        <section className="room-info-card panel">
          <div className="room-info-card__head">
            <div>
              <span className="eyebrow">Members</span>
              <h3>房间成员</h3>
            </div>
            <span>
              <Users size={12} /> {members.length} 人
            </span>
          </div>
          <div className="room-member-list">
            {members.map((person) => (
              <div key={person.name} className="room-member">
                <Avatar name={person.name} color={person.color} />
                <div>
                  <strong>{person.name === '阿屿' ? '阿屿（你）' : person.name}</strong>
                  <span>
                    {person.name === room.host.name ? (
                      <>
                        <Crown size={10} /> 房主
                      </>
                    ) : person.name === ME.name ? (
                      sync.role === 'host' ? (
                        '本机同步基准'
                      ) : (
                        '通过邀请加入'
                      )
                    ) : (
                      '已加入'
                    )}
                  </span>
                </div>
                <span className="room-member__status">
                  <i /> 在线
                </span>
              </div>
            ))}
            <button
              type="button"
              className="room-member room-member--invite"
              onClick={() => void copyInvite()}
            >
              <span className="room-member__plus">+</span>
              <div>
                <strong>邀请更多朋友</strong>
                <span>分享链接或邀请码 {room.code}</span>
              </div>
            </button>
          </div>
        </section>

        <section className="room-info-card panel">
          <div className="room-info-card__head">
            <div>
              <span className="eyebrow">Sync protocol</span>
              <h3>同步状态</h3>
            </div>
            <ShieldCheck size={15} />
          </div>
          <div className="sync-metrics">
            <div>
              <span>网络延迟</span>
              <strong>{sync.role === 'host' ? '基准' : `${sync.latency} ms`}</strong>
            </div>
            <div>
              <span>纠偏阈值</span>
              <strong>800 ms</strong>
            </div>
            <div>
              <span>心跳间隔</span>
              <strong>2.2 s</strong>
            </div>
          </div>
          <div className="sync-visual">
            {[18, 34, 22, 52, 28, 40, 24, 60, 30, 44, 26, 48].map((height, index) => (
              <span key={index} style={{ height }} />
            ))}
          </div>
          <p className="sync-explainer">
            主持人定期广播权威时间轴；访客偏离超过 0.8 秒时 seek，未超过时保持本地平滑播放。
            生产环境会在服务端维护 room state，并用 ping 估算单向延迟。
          </p>
          <div className="sync-role-row">
            <Radio size={13} />
            <span>{ROLE_LABEL[sync.role]}</span>
            <Check size={12} />
          </div>
        </section>
      </div>
    </div>
  )
}

function SparklePin() {
  return (
    <span className="pin-icon">
      <MessageSquare size={11} />
    </span>
  )
}

interface RoomEpisodeItem {
  id?: string
  number: number
  title: string | null
  airDate: string | null
}

function roomAirDate(value: string | null | undefined): string | null {
  const date = value?.slice(0, 10)
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
}

function RoomEpisodeList({
  episodes,
  current,
  airedEpisodes,
  totalEpisodes,
  onSelect,
}: {
  episodes: RoomEpisodeItem[]
  current: number
  airedEpisodes: number
  totalEpisodes: number
  onSelect: (episode: RoomEpisodeItem) => void
}) {
  return (
    <div className="watch-eps panel">
      <div className="watch-eps__head">
        <div>
          <span className="eyebrow">Episodes</span>
          <h3>选集</h3>
        </div>
        <span>
          {airedEpisodes} / {totalEpisodes} 话
        </span>
      </div>
      <div className="watch-eps__list">
        {episodes.map((item) => {
          const active = item.number === current
          const canPlay = item.number <= airedEpisodes
          const title = canPlay ? (item.title ?? `第 ${item.number} 话`) : '未播出'
          if (active) {
            return (
              <div
                key={item.number}
                className={cx('watch-ep is-active', !canPlay && 'is-locked')}
                aria-current="true"
              >
                <span className="watch-ep__num">{String(item.number).padStart(2, '0')}</span>
                <span className="watch-ep__body">
                  <strong>{title}</strong>
                  <small>{shortDate(item.airDate)}</small>
                </span>
                {canPlay ? (
                  <span className="watch-ep__playing">
                    <span /> <span /> <span />
                  </span>
                ) : (
                  <Lock size={11} />
                )}
              </div>
            )
          }
          return (
            <button
              key={item.number}
              type="button"
              className={cx('watch-ep', !canPlay && 'is-locked')}
              onClick={() => onSelect(item)}
              title={canPlay ? '切换到这一集' : '切换到这一集（未播出）'}
            >
              <span className="watch-ep__num">{String(item.number).padStart(2, '0')}</span>
              <span className="watch-ep__body">
                <strong>{title}</strong>
                <small>{shortDate(item.airDate)}</small>
              </span>
              {canPlay ? <Play size={11} /> : <Lock size={11} />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface RoomFetchKey {
  roomId: string | undefined
  authStatus: AuthStatus
  user: ApiUser | null
  refresh: () => Promise<void>
}

interface RoomFetchState {
  key: RoomFetchKey
  snapshot: ApiRoomSnapshot | null
  episodeList: ApiEpisodeSummary[]
  animeDetail: ApiAnimeDetail | null
  loading: boolean
  error: string | null
}

interface RoomPlaybackFetch {
  episodeId: string
  playback: ApiPlaybackReady | null
  error: string | null
}

function matchesRoomFetchKey(state: RoomFetchState, key: RoomFetchKey): boolean {
  return (
    state.key.roomId === key.roomId &&
    state.key.authStatus === key.authStatus &&
    state.key.user === key.user &&
    state.key.refresh === key.refresh
  )
}

function ApiRoomPage({ roomId }: { roomId?: string }) {
  const { user, status: authStatus, refresh } = useAuth()
  const { toast } = useToast()
  const { saveProgress } = useLibrary()
  const playerRef = useRef<VideoPlayerHandle>(null)
  const chatListRef = useRef<HTMLDivElement>(null)
  const lastApiSave = useRef(0)
  const lastEpisodeRef = useRef<{ roomId: string; episodeId: string } | null>(null)
  const playbackStartedRef = useRef(false)
  const [chatText, setChatText] = useState('')
  const [roomFetch, setRoomFetch] = useState<RoomFetchState | null>(null)
  const [playbackFetch, setPlaybackFetch] = useState<RoomPlaybackFetch | null>(null)
  const [autoPlayEpisodeId, setAutoPlayEpisodeId] = useState<string | null>(null)

  const fetchMatches =
    roomFetch !== null &&
    roomFetch.key.roomId === roomId &&
    roomFetch.key.authStatus === authStatus &&
    roomFetch.key.user === user &&
    roomFetch.key.refresh === refresh
  const fetched = fetchMatches ? roomFetch : null
  const snapshot = fetched?.snapshot ?? null
  const episodeList = fetched?.episodeList ?? []
  const animeDetail = fetched?.animeDetail ?? null
  const loading = !roomId
    ? false
    : authStatus === 'loading'
      ? true
      : !user
        ? false
        : fetched
          ? fetched.loading
          : true
  const error = !roomId
    ? '房间不存在'
    : authStatus === 'loading'
      ? null
      : !user
        ? '登录后才能加入放映室'
        : (fetched?.error ?? null)

  const sync = useRoomSocketSync({
    roomId: snapshot?.room.id ?? '',
    userId: user?.id ?? '',
    playerRef,
    startedRef: playbackStartedRef,
  })

  useEffect(() => {
    playbackStartedRef.current = false
  }, [roomId])
  const socketRoom =
    snapshot && sync.room?.id === snapshot.room.id ? sync.room : (snapshot?.room ?? null)
  const latestState =
    snapshot && sync.state?.roomId === snapshot.state.roomId
      ? sync.state
      : (snapshot?.state ?? null)
  const roomEpisodeId = socketRoom?.episodeId ?? null

  useEffect(() => {
    if (!roomId || authStatus === 'loading' || !user) return
    const requestKey: RoomFetchKey = { roomId, authStatus, user, refresh }
    const initialState: RoomFetchState = {
      key: requestKey,
      snapshot: null,
      episodeList: [],
      animeDetail: null,
      loading: true,
      error: null,
    }
    const updateRoom = (patch: Partial<Omit<RoomFetchState, 'key'>>) => {
      setRoomFetch((prev) => ({
        ...(prev && matchesRoomFetchKey(prev, requestKey) ? prev : initialState),
        ...patch,
        key: requestKey,
      }))
    }
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 10_000)

    joinRoom(roomId, controller.signal)
      .then(async (roomSnapshot) => {
        if (!active) return
        updateRoom({ snapshot: roomSnapshot })
        const detail = await fetchAnimeDetail(
          roomSnapshot.room.episode.anime.slug,
          controller.signal,
        ).catch(() => null)
        if (active && detail) {
          updateRoom({ animeDetail: detail, episodeList: detail.episodes })
        }
      })
      .catch((reason) => {
        if (!active) return
        if (reason instanceof ApiError && reason.status === 401) void refresh()
        updateRoom({ error: reason instanceof Error ? reason.message : '加入房间失败' })
      })
      .finally(() => {
        if (active) updateRoom({ loading: false })
        window.clearTimeout(timer)
      })

    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [authStatus, refresh, roomId, user])

  useEffect(() => {
    if (!user || !roomEpisodeId) return
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 10_000)

    getPlaybackByEpisode(roomEpisodeId, controller.signal)
      .then((source) => {
        if (!active) return
        if (source.ready) {
          setPlaybackFetch({ episodeId: roomEpisodeId, playback: source, error: null })
        } else if (source.reason === 'failed') {
          setPlaybackFetch({
            episodeId: roomEpisodeId,
            playback: null,
            error: source.error ?? '媒体处理失败',
          })
        } else {
          setPlaybackFetch({
            episodeId: roomEpisodeId,
            playback: null,
            error: '这一集还在下载或转码',
          })
        }
      })
      .catch((reason) => {
        if (!active) return
        if (reason instanceof ApiError && reason.status === 401) void refresh()
        setPlaybackFetch({
          episodeId: roomEpisodeId,
          playback: null,
          error: reason instanceof Error ? reason.message : '播放源读取失败',
        })
      })
      .finally(() => window.clearTimeout(timer))

    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [refresh, roomEpisodeId, user])

  useEffect(() => {
    if (!socketRoom) return
    const previous = lastEpisodeRef.current
    lastEpisodeRef.current = { roomId: socketRoom.id, episodeId: socketRoom.episodeId }
    if (
      previous === null ||
      previous.roomId !== socketRoom.id ||
      previous.episodeId === socketRoom.episodeId
    ) {
      return
    }
    setAutoPlayEpisodeId(socketRoom.episodeId)
  }, [socketRoom])

  useEffect(() => {
    const list = chatListRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
  }, [sync.messages.length])

  if (loading) {
    return (
      <div className="page">
        <div className="empty-state">
          <h3>正在加入放映室</h3>
          <p>读取房间状态和片源中。</p>
        </div>
      </div>
    )
  }

  if (!user) {
    return (
      <div className="page">
        <div className="empty-state">
          <h3>登录后加入放映室</h3>
          <p>{error ?? '放映室需要账号会话和成员身份。'}</p>
          <Link
            to={`/login?from=${encodeURIComponent(`/rooms/${roomId ?? ''}`)}`}
            className="btn btn--primary btn--sm"
          >
            去登录
          </Link>
        </div>
      </div>
    )
  }

  if (!snapshot) {
    return (
      <div className="page">
        <div className="empty-state">
          <h3>无法加入放映室</h3>
          <p>{error ?? '房间不存在或已经散场。'}</p>
          <Link to="/rooms" className="btn btn--ghost btn--sm">
            回到放映室
          </Link>
        </div>
      </div>
    )
  }

  const room = socketRoom ?? snapshot.room
  const anime = room.episode.anime
  const episode = room.episode
  const members = sync.members.length > 0 ? sync.members : snapshot.members
  const currentMember = members.find((member) => member.userId === user.id)
  const canControl = room.hostId === user.id || currentMember?.role === 'CO_HOST'
  const playback = playbackFetch?.episodeId === episode.id ? playbackFetch.playback : null
  const playbackError = playbackFetch?.episodeId === episode.id ? playbackFetch.error : null
  const playbackStartTime = latestState?.episodeId === episode.id ? latestState.currentTime : 0
  const source = playback?.hlsUrl ?? playback?.directUrl ?? null
  const fallbackSrc = playback?.hlsUrl && playback.directUrl ? playback.directUrl : undefined
  const poster = playback?.mediaSource.posterUrl ?? anime.coverPath ?? ''
  const quality = playback?.mediaSource.height ? `${playback.mediaSource.height}P` : null
  const sourceLabel = playback?.hlsUrl ? 'ROOM · HLS' : playback ? 'ROOM · 直连' : 'ROOM'
  const invitation = `${window.location.origin}/rooms/${room.id} 邀请码 ${room.code}`
  const roomEpisodes: RoomEpisodeItem[] =
    episodeList.length > 0
      ? episodeList.map((item) => ({
          id: item.id,
          number: item.number,
          title: item.title,
          airDate: roomAirDate(item.airDate),
        }))
      : [{ id: episode.id, number: episode.number, title: episode.title, airDate: null }]
  const airedEpisodes = animeDetail?.airedEpisodes ?? episode.number
  const totalEpisodes = Math.max(
    animeDetail?.totalEpisodes ?? anime.totalEpisodes ?? 0,
    airedEpisodes,
  )
  const progressAnime = animeDetail
    ? {
        status:
          animeDetail.status === 'FINISHED'
            ? ('finished' as const)
            : animeDetail.status === 'UPCOMING'
              ? ('upcoming' as const)
              : ('airing' as const),
        totalEpisodes: animeDetail.totalEpisodes,
        episodes: episodeList,
      }
    : { totalEpisodes: anime.totalEpisodes }

  const switchEpisode = (target: RoomEpisodeItem) => {
    if (target.number === episode.number) return
    if (!canControl) {
      toast('只有房主或联合主持可以切换集数', 'info')
      return
    }
    if (!target.id || !sync.switchEpisode(target.id)) {
      toast('房间连接中，请稍后再试', 'info')
    }
  }

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(invitation)
      toast('邀请码和链接已复制')
    } catch {
      toast('复制失败，请手动复制邀请码', 'info')
    }
  }

  const syncProgress = (seconds: number, duration: number, force = false, completed = false) => {
    if (!playback || !user) return
    if (!force && seconds < 3) return
    if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) return
    const now = Date.now()
    if (!force && now - lastApiSave.current < 15_000) return
    lastApiSave.current = now
    const safeDuration = Math.max(1, Math.min(86_400, Math.round(duration)))
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8_000)
    void saveProgressApi(
      playback.episode.id,
      {
        positionSec: Math.max(0, Math.min(safeDuration, Math.round(seconds))),
        durationSec: safeDuration,
        completed,
        clientUpdatedAt: new Date().toISOString(),
      },
      controller.signal,
    )
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) void refresh()
      })
      .finally(() => window.clearTimeout(timer))
  }

  const sendChat = () => {
    const text = chatText.trim()
    if (!text) return
    if (!sync.sendChat(text)) {
      toast('聊天连接中，请稍后再试', 'info')
      return
    }
    setChatText('')
  }

  return (
    <div className="page room-page watch-page">
      <div className="watch-topbar">
        <Link to="/index" className="back-link">
          <ArrowLeft size={14} /> 番剧索引
        </Link>
        <div className="watch-topbar__right">
          <span className="watch-topbar__tag">
            <span className="watch-topbar__dot" /> 正在观看 {episodeLabel(episode.number)}
          </span>
          <span className="room-topbar__code">
            ROOM · {room.code}
            <button type="button" onClick={() => void copyInvite()} aria-label="复制邀请码">
              <Copy size={11} />
            </button>
          </span>
          <Link to="/rooms" className="watch-topbar__date">
            所有放映室
          </Link>
        </div>
      </div>

      <div className="watch-layout">
        <main className="watch-main">
          <div className="room-player">
            {playback && source ? (
              <VideoPlayer
                ref={playerRef}
                src={source}
                fallbackSrc={fallbackSrc}
                poster={poster}
                title={`${anime.titleCn} · ${episodeLabel(episode.number)}`}
                startTime={playbackStartTime}
                autoPlay={autoPlayEpisodeId === episode.id}
                showPoster={autoPlayEpisodeId === null}
                hideResumeHint
                playbackLocked={!canControl}
                subtitles={playback.subtitles}
                sourceLabel={sourceLabel}
                qualityLabel={quality ?? undefined}
                syncBadge={
                  <span className="player-sync-badge">
                    <span className={cx('sync-dot', canControl ? 'is-host' : 'is-live')} />
                    {canControl ? '你的时间轴是基准' : `同步延迟 ${sync.latency}ms`}
                  </span>
                }
                danmakuEnabled={false}
                onPlay={() => {
                  playbackStartedRef.current = true
                  if (!sync.isApplying()) sync.notifyPlay()
                }}
                onPause={() => {
                  if (!sync.isApplying()) sync.notifyPause()
                  const player = playerRef.current
                  if (player) syncProgress(player.getTime(), playback.durationSec ?? 0, true)
                }}
                onSeeked={(time) => {
                  if (!sync.isApplying()) sync.notifySeek(time)
                  syncProgress(time, playback.durationSec ?? 0, true)
                }}
                onEnded={() =>
                  syncProgress(playback.durationSec ?? 0, playback.durationSec ?? 0, true, true)
                }
                onProgress={(seconds, duration) => {
                  saveProgress(anime.slug, episode.number, seconds, duration, progressAnime)
                  syncProgress(seconds, duration)
                }}
              />
            ) : (
              <div className="player-gate panel" role="status">
                <span className="player-gate__icon">
                  <Radio size={24} />
                </span>
                <span className="eyebrow">Room playback</span>
                <h3>{playbackError ? '这一集暂时无法播放' : '正在读取片源'}</h3>
                <p>{playbackError ?? '房间已连接，媒体源还在准备中。'}</p>
                <div className="player-gate__actions">
                  <Link
                    to={`/watch/${anime.slug}/${episode.number}`}
                    className="btn btn--primary btn--sm"
                  >
                    去普通播放页
                  </Link>
                </div>
              </div>
            )}
          </div>

          <div className="watch-head">
            <div className="watch-head__main">
              <div className="watch-head__eyebrow">
                <span>{episodeLabel(episode.number)}</span>
                <span className="watch-head__slash">/</span>
                <span>{anime.titleCn}</span>
              </div>
              <h1>{episode.title ?? room.name}</h1>
              <p className="watch-head__jp">
                {room.name} · 房主 {room.host.name}
              </p>
              <div className="watch-head__meta">
                <span>房间 {room.code}</span>
                <span>·</span>
                <span>{members.length} 人已加入</span>
                <span>·</span>
                <span>{sync.connected ? '实时同步' : '正在连接同步'}</span>
              </div>
            </div>
            <div className="watch-head__actions">
              <span className={cx('room-sync-chip', canControl && 'is-host')}>
                <i />
                {ROLE_LABEL[sync.role] ?? ROLE_LABEL.connecting}
                {!canControl && sync.latency > 0 && <em>{sync.latency} ms</em>}
              </span>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void copyInvite()}
              >
                <Link2 size={13} /> 邀请朋友
              </button>
              <Link
                to={`/watch/${anime.slug}/${episode.number}`}
                className="btn btn--ghost btn--sm"
              >
                普通播放页
              </Link>
            </div>
          </div>

          <div className="room-underbar">
            <div className="room-underbar__people">
              <div className="avatar-stack">
                {members.slice(0, 4).map((member) => (
                  <Avatar
                    key={member.userId}
                    name={member.user.name}
                    color={roomUserColor(member.user.name)}
                    size="sm"
                  />
                ))}
              </div>
              <div>
                <strong>{members.length} 人已加入</strong>
                <span>{members.map((member) => member.user.name).join('、')}</span>
              </div>
            </div>
            <div className="room-underbar__now">
              <Clock3 size={12} />
              <span>房主控制播放 · 偏差超过 0.8 秒自动纠偏</span>
            </div>
            <button
              type="button"
              className="room-underbar__invite"
              onClick={() => void copyInvite()}
            >
              <Copy size={12} /> {room.code}
            </button>
          </div>

          <div className="room-notice">
            <Wifi size={14} />
            <p>
              <strong>{sync.connected ? '实时同步已连接：' : '正在连接同步：'}</strong>
              {sync.error ??
                (canControl
                  ? '你是房间控制者，播放、暂停、切集和进度会广播给所有成员。'
                  : '播放和切集由房主或联合主持控制；你仍可调整音量、字幕、画中画和全屏。')}
            </p>
          </div>
        </main>

        <aside className="watch-aside">
          <RoomEpisodeList
            episodes={roomEpisodes}
            current={episode.number}
            airedEpisodes={airedEpisodes}
            totalEpisodes={totalEpisodes}
            onSelect={switchEpisode}
          />

          <div className="room-chat">
            <div className="room-chat__head">
              <div>
                <span className="eyebrow">Live chat</span>
                <h2>
                  <MessageSquare size={15} /> 放映室聊天
                </h2>
              </div>
              <span className="room-chat__online">
                <i /> {members.length}
              </span>
            </div>

            <div className="room-chat__pinned">
              <SparklePin />
              <span>
                本房间固定播放 <strong>{episodeLabel(episode.number)}</strong>，剧透请自觉折叠。
              </span>
            </div>

            <div className="room-chat__list" ref={chatListRef}>
              {sync.messages.length === 0 ? (
                <p className="room-chat__empty">还没有聊天，打个招呼吧。</p>
              ) : (
                sync.messages.map((message) => (
                  <div key={message.id} className={cx('chat-message', message.self && 'is-self')}>
                    <Avatar name={message.author} color={message.color} size="sm" />
                    <div className="chat-message__body">
                      <div className="chat-message__top">
                        <strong>{message.self ? '你' : message.author}</strong>
                        <span>{relativeTime(message.time)}</span>
                      </div>
                      <p>{message.text}</p>
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              className="room-chat__form"
              onSubmit={(event) => {
                event.preventDefault()
                sendChat()
              }}
            >
              <input
                value={chatText}
                maxLength={200}
                placeholder="说点什么，别剧透…"
                onChange={(event) => setChatText(event.target.value)}
                aria-label="发送聊天消息"
              />
              <button type="submit" aria-label="发送" disabled={!chatText.trim()}>
                <Send size={15} />
              </button>
            </form>
          </div>
        </aside>
      </div>

      <div className="room-info-grid">
        <section className="room-info-card panel">
          <div className="room-info-card__head">
            <div>
              <span className="eyebrow">Members</span>
              <h3>房间成员</h3>
            </div>
            <span>
              <Users size={12} /> {members.length} 人
            </span>
          </div>
          <div className="room-member-list">
            {members.map((member) => (
              <div key={member.userId} className="room-member">
                <Avatar name={member.user.name} color={roomUserColor(member.user.name)} />
                <div>
                  <strong>
                    {member.user.name}
                    {member.userId === user.id ? '（你）' : ''}
                  </strong>
                  <span>
                    {member.role === 'HOST' ? (
                      <>
                        <Crown size={10} /> 房主
                      </>
                    ) : member.role === 'CO_HOST' ? (
                      '联合主持'
                    ) : (
                      '成员'
                    )}
                  </span>
                </div>
                <span className="room-member__status">
                  <i /> 已加入
                </span>
              </div>
            ))}
            <button
              type="button"
              className="room-member room-member--invite"
              onClick={() => void copyInvite()}
            >
              <span className="room-member__plus">+</span>
              <div>
                <strong>邀请更多朋友</strong>
                <span>分享链接或邀请码 {room.code}</span>
              </div>
            </button>
          </div>
        </section>

        <section className="room-info-card panel">
          <div className="room-info-card__head">
            <div>
              <span className="eyebrow">Sync protocol</span>
              <h3>同步状态</h3>
            </div>
            <ShieldCheck size={15} />
          </div>
          <div className="sync-metrics">
            <div>
              <span>网络延迟</span>
              <strong>{canControl ? '基准' : `${sync.latency} ms`}</strong>
            </div>
            <div>
              <span>纠偏阈值</span>
              <strong>800 ms</strong>
            </div>
            <div>
              <span>心跳间隔</span>
              <strong>2.2 s</strong>
            </div>
          </div>
          <div className="sync-visual">
            {[18, 34, 22, 52, 28, 40, 24, 60, 30, 44, 26, 48].map((height, index) => (
              <span key={index} style={{ height }} />
            ))}
          </div>
          <p className="sync-explainer">
            服务端保存房间时间轴；房主每 2.2 秒发送心跳，访客偏差超过 0.8 秒时硬 seek。 连接中断后
            Socket.IO 会自动重连并重新拉取快照。
          </p>
          <div className="sync-role-row">
            <Radio size={13} />
            <span>{ROLE_LABEL[sync.role] ?? ROLE_LABEL.connecting}</span>
            <Check size={12} />
          </div>
        </section>
      </div>
    </div>
  )
}
