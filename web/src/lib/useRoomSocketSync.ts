import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Socket } from 'socket.io-client'
import { API_BASE } from '../api/client'
import { listRoomMessages, sendRoomMessage } from '../api/rooms'
import type {
  ApiRoomChatEvent,
  ApiRoomControlInput,
  ApiRoomEpisodeEvent,
  ApiRoomEpisodeInput,
  ApiRoomErrorEvent,
  ApiRoomMember,
  ApiRoomMessage,
  ApiRoomPong,
  ApiRoomPresenceEvent,
  ApiRoomSnapshot,
  ApiRoomState,
  ApiRoomStateEvent,
  ApiRoomSummary,
} from '../api/types'
import type { VideoPlayerHandle } from '../components/player/VideoPlayer'
import type { ChatMessage } from '../types'
import { roomUserColor } from './room-colors'

export type RoomSyncRole = 'host' | 'co-host' | 'guest' | 'connecting' | 'offline'

const DRIFT_SEEK_SECONDS = 0.8
const APPLY_GUARD_MS = 420
const HEARTBEAT_MS = 2_200
const PING_INTERVAL_MS = 5_000
const CONTROL_ACK_TIMEOUT_MS = 4_000

function socketOrigin(): string {
  return new URL(API_BASE, window.location.origin).origin
}

function socketPath(): string {
  const base = new URL(API_BASE, window.location.origin)
  const prefix = base.pathname.replace(/\/+$/, '').replace(/\/api$/, '')
  return `${prefix || ''}/socket.io`
}

function toChatMessage(message: ApiRoomMessage, userId: string): ChatMessage {
  const name = message.user.name.trim() || message.user.username
  return {
    id: message.id,
    author: name,
    color: roomUserColor(name),
    text: message.body,
    time: new Date(message.createdAt).getTime(),
    self: message.userId === userId,
  }
}

interface UseRoomSocketSyncOptions {
  roomId: string
  userId: string
  playerRef: RefObject<VideoPlayerHandle | null>
  startedRef?: RefObject<boolean>
}

export interface RoomSocketSync {
  role: RoomSyncRole
  connected: boolean
  latency: number
  members: ApiRoomMember[]
  messages: ChatMessage[]
  error: string | null
  room: ApiRoomSummary | null
  state: ApiRoomState | null
  isApplying: () => boolean
  notifyPlay: () => void
  notifyPause: () => void
  notifySeek: (time: number) => void
  switchEpisode: (episodeId: string) => boolean
  sendChat: (text: string) => boolean
}

interface RoomSessionState {
  roomId: string
  userId: string
  role: RoomSyncRole
  connected: boolean
  members: ApiRoomMember[]
  messages: ChatMessage[]
  error: string | null
}

function createSessionState(roomId: string, userId: string): RoomSessionState {
  return {
    roomId,
    userId,
    role: 'connecting',
    connected: false,
    members: [],
    messages: [],
    error: null,
  }
}

export function useRoomSocketSync({
  roomId,
  userId,
  playerRef,
  startedRef,
}: UseRoomSocketSyncOptions): RoomSocketSync {
  const [session, setSession] = useState<RoomSessionState>(() => createSessionState(roomId, userId))
  const [latency, setLatency] = useState(0)
  const [latest, setLatest] = useState<{
    roomId: string
    userId: string
    room: ApiRoomSummary
    state: ApiRoomState
  } | null>(null)

  const updateSession = (updater: (current: RoomSessionState) => RoomSessionState) => {
    setSession((previous) => {
      const base =
        previous.roomId === roomId && previous.userId === userId
          ? previous
          : createSessionState(roomId, userId)
      return updater(base)
    })
  }
  const setRole = (next: RoomSyncRole) => {
    updateSession((current) => ({ ...current, role: next }))
  }
  const setConnected = (next: boolean) => {
    updateSession((current) => ({ ...current, connected: next }))
  }
  const setMembers = (next: ApiRoomMember[]) => {
    updateSession((current) => ({ ...current, members: next }))
  }
  const setMessages = (next: ChatMessage[] | ((current: ChatMessage[]) => ChatMessage[])) => {
    updateSession((current) => ({
      ...current,
      messages: typeof next === 'function' ? next(current.messages) : next,
    }))
  }
  const setError = (next: string | null) => {
    updateSession((current) => ({ ...current, error: next }))
  }

  const socketRef = useRef<Socket | null>(null)
  const stateRef = useRef<ApiRoomState | null>(null)
  const versionRef = useRef(0)
  const canControlRef = useRef(false)
  const applyingRef = useRef(false)
  const applyTimerRef = useRef<number | null>(null)
  const clockOffsetRef = useRef(0)
  const bestRttRef = useRef<number | null>(null)
  const inFlightRef = useRef(false)
  const pendingControlRef = useRef<{ action: ApiRoomControlInput['action']; time: number } | null>(
    null,
  )
  const controlTimerRef = useRef<number | null>(null)
  const rejoinTimerRef = useRef<number | null>(null)
  const rejoinAttemptsRef = useRef(0)
  const seenMessagesRef = useRef(new Set<string>())
  const membersRef = useRef<ApiRoomMember[]>([])

  const applyGuard = () => {
    applyingRef.current = true
    if (applyTimerRef.current) window.clearTimeout(applyTimerRef.current)
    applyTimerRef.current = window.setTimeout(() => {
      applyingRef.current = false
      applyTimerRef.current = null
    }, APPLY_GUARD_MS)
  }

  const serverNow = () => Date.now() + clockOffsetRef.current

  const targetTime = (state: ApiRoomState, eventServerNow: number): number => {
    if (!state.playing) return state.currentTime
    const elapsedOnServer = Math.max(0, (eventServerNow - state.updatedAt) / 1000)
    return state.currentTime + elapsedOnServer
  }

  const applyState = (state: ApiRoomState, eventServerNow: number, force = false) => {
    if (startedRef?.current === false) return
    const player = playerRef.current
    if (!player) return
    if (state.hostId === userId && !force) return

    const target = targetTime(state, eventServerNow)
    const drift = target - player.getTime()
    const shouldPlay = state.playing && state.status !== 'buffering'

    if (!force && !shouldPlay && player.isPaused() && Math.abs(drift) < DRIFT_SEEK_SECONDS) return

    applyGuard()
    if (shouldPlay && player.isPaused()) player.play()
    if (!shouldPlay && !player.isPaused()) player.pause()
    if (force || Math.abs(drift) > DRIFT_SEEK_SECONDS) player.seek(target)
  }

  const applyLatest = (force = false) => {
    const current = stateRef.current
    if (!current) return
    applyState(current, serverNow(), force)
  }

  const setRoleFromState = (state: ApiRoomState, roomMembers: ApiRoomMember[]) => {
    const member = roomMembers.find((entry) => entry.userId === userId)
    const canControl = state.hostId === userId || member?.role === 'CO_HOST'
    canControlRef.current = canControl
    setRole(state.hostId === userId ? 'host' : member?.role === 'CO_HOST' ? 'co-host' : 'guest')
  }

  const mergeMessages = (incoming: ApiRoomMessage[]) => {
    const next = [...incoming]
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
      .filter((message) => !seenMessagesRef.current.has(message.id))
      .map((message) => toChatMessage(message, userId))
    if (next.length === 0) return
    for (const message of next) seenMessagesRef.current.add(message.id)
    setMessages((current) =>
      [...current, ...next].sort((left, right) => left.time - right.time).slice(-200),
    )
  }

  const loadMessages = async (signal?: AbortSignal) => {
    try {
      const history = await listRoomMessages(roomId, 100, signal)
      mergeMessages(history)
    } catch {
      // Chat history is supplementary; the socket remains usable if it fails.
    }
  }

  const flushControl = () => {
    const pending = pendingControlRef.current
    const socket = socketRef.current
    if (!pending || !socket || !canControlRef.current || inFlightRef.current) return
    pendingControlRef.current = null
    inFlightRef.current = true
    socket.emit('room:control', {
      action: pending.action,
      time: pending.time,
      version: versionRef.current,
    } satisfies ApiRoomControlInput)
    if (controlTimerRef.current) window.clearTimeout(controlTimerRef.current)
    controlTimerRef.current = window.setTimeout(() => {
      inFlightRef.current = false
      controlTimerRef.current = null
      if (socket.connected) socket.emit('room:join', { roomId })
    }, CONTROL_ACK_TIMEOUT_MS)
  }

  const sendControl = (action: ApiRoomControlInput['action'], time: number) => {
    if (!canControlRef.current) {
      applyLatest(true)
      return
    }
    pendingControlRef.current = { action, time: Math.max(0, time) }
    flushControl()
  }

  const handleState = (event: ApiRoomStateEvent) => {
    const state = event.state
    stateRef.current = state
    versionRef.current = state.version
    inFlightRef.current = false
    if (controlTimerRef.current) {
      window.clearTimeout(controlTimerRef.current)
      controlTimerRef.current = null
    }
    setRoleFromState(state, membersRef.current)
    applyState(state, event.serverNow)
    flushControl()
  }

  const handleEpisode = (event: ApiRoomEpisodeEvent) => {
    stateRef.current = event.state
    versionRef.current = event.state.version
    inFlightRef.current = false
    pendingControlRef.current = null
    if (controlTimerRef.current) {
      window.clearTimeout(controlTimerRef.current)
      controlTimerRef.current = null
    }
    setRoleFromState(event.state, membersRef.current)
    setLatest({ roomId, userId, room: event.room, state: event.state })
    // The old player is about to unmount while the new episode's source loads.
    applyGuard()
  }

  const handlePresence = (event: ApiRoomPresenceEvent) => {
    membersRef.current = event.members
    setMembers(event.members)
    const state = stateRef.current
    if (state) setRoleFromState(state, event.members)
  }

  useEffect(() => {
    if (!roomId || !userId) return
    let disposed = false
    let socket: Socket | null = null
    let pingTimer: number | null = null
    let heartbeatTimer: number | null = null
    let historyAbort: AbortController | null = null
    const seenMessages = seenMessagesRef.current

    stateRef.current = null
    versionRef.current = 0
    canControlRef.current = false
    membersRef.current = []
    seenMessages.clear()
    rejoinAttemptsRef.current = 0

    const handlePong = (pong: ApiRoomPong) => {
      if (typeof pong.t0 !== 'number') return
      const rtt = Math.max(0, Date.now() - pong.t0)
      const offset = pong.serverNow - (pong.t0 + rtt / 2)
      if (bestRttRef.current === null || rtt <= bestRttRef.current) {
        bestRttRef.current = rtt
        clockOffsetRef.current = offset
        setLatency(Math.round(rtt))
      }
    }

    const connect = async () => {
      try {
        const { io } = await import('socket.io-client')
        if (disposed) return
        socket = io(`${socketOrigin()}/rooms`, {
          path: socketPath(),
          withCredentials: true,
          transports: ['websocket', 'polling'],
        })
      } catch {
        if (disposed) return
        setConnected(false)
        setRole('offline')
        setError('房间连接失败')
        return
      }
      if (!socket) return
      socketRef.current = socket

      socket.on('connect', () => {
        if (disposed) return
        setConnected(true)
        setError(null)
        bestRttRef.current = null
        rejoinAttemptsRef.current = 0
        socket?.emit('room:join', { roomId })
        socket?.emit('room:ping', { t0: Date.now() })
      })

      socket.on('disconnect', () => {
        if (disposed) return
        setConnected(false)
        setRole('offline')
        canControlRef.current = false
        inFlightRef.current = false
        pendingControlRef.current = null
        if (controlTimerRef.current) {
          window.clearTimeout(controlTimerRef.current)
          controlTimerRef.current = null
        }
      })

      socket.on('connect_error', (reason) => {
        if (disposed) return
        setConnected(false)
        setRole('offline')
        setError(reason instanceof Error ? reason.message : '房间连接失败')
      })

      socket.on('room:snapshot', (snapshot: ApiRoomSnapshot) => {
        if (disposed) return
        const previousEpisodeId = stateRef.current?.episodeId
        stateRef.current = snapshot.state
        versionRef.current = snapshot.state.version
        membersRef.current = snapshot.members
        setMembers(snapshot.members)
        setRoleFromState(snapshot.state, snapshot.members)
        setLatest({ roomId, userId, room: snapshot.room, state: snapshot.state })
        setError(null)
        rejoinAttemptsRef.current = 0
        if (previousEpisodeId === undefined || previousEpisodeId === snapshot.state.episodeId) {
          applyState(snapshot.state, snapshot.serverNow, true)
        }
        historyAbort?.abort()
        historyAbort = new AbortController()
        void loadMessages(historyAbort.signal)
      })

      socket.on('room:state', (event: ApiRoomStateEvent) => {
        if (disposed) return
        handleState(event)
      })

      socket.on('room:episode', (event: ApiRoomEpisodeEvent) => {
        if (disposed) return
        handleEpisode(event)
      })

      socket.on('room:presence', (event: ApiRoomPresenceEvent) => {
        if (disposed) return
        handlePresence(event)
      })

      socket.on('room:chat', (event: ApiRoomChatEvent) => {
        if (disposed) return
        mergeMessages([event.message])
      })

      socket.on('room:pong', (pong: ApiRoomPong) => {
        if (disposed) return
        handlePong(pong)
      })

      socket.on('room:error', (event: ApiRoomErrorEvent) => {
        if (disposed) return
        setError(event.message)
        if (event.code === 'CONFLICT') {
          inFlightRef.current = false
          pendingControlRef.current = null
          if (rejoinAttemptsRef.current >= 3) {
            setRole('offline')
            setError('房间同步状态冲突，请刷新页面')
            return
          }
          const delay = 800 * (rejoinAttemptsRef.current + 1)
          rejoinAttemptsRef.current += 1
          if (rejoinTimerRef.current) window.clearTimeout(rejoinTimerRef.current)
          rejoinTimerRef.current = window.setTimeout(() => {
            rejoinTimerRef.current = null
            if (socket?.connected) socket.emit('room:join', { roomId })
          }, delay)
        }
        if (event.code === 'UNAUTHORIZED' || event.code === 'NOT_FOUND') {
          setRole('offline')
          canControlRef.current = false
        }
      })

      pingTimer = window.setInterval(() => {
        if (socket?.connected) socket.emit('room:ping', { t0: Date.now() })
      }, PING_INTERVAL_MS)

      heartbeatTimer = window.setInterval(() => {
        const player = playerRef.current
        if (!player || !canControlRef.current || !socket?.connected) return
        if (startedRef?.current === false) return
        sendControl(player.isPaused() ? 'pause' : 'play', player.getTime())
      }, HEARTBEAT_MS)
    }

    void connect()

    return () => {
      disposed = true
      if (pingTimer) window.clearInterval(pingTimer)
      if (heartbeatTimer) window.clearInterval(heartbeatTimer)
      if (applyTimerRef.current) window.clearTimeout(applyTimerRef.current)
      if (controlTimerRef.current) window.clearTimeout(controlTimerRef.current)
      if (rejoinTimerRef.current) window.clearTimeout(rejoinTimerRef.current)
      historyAbort?.abort()
      socket?.disconnect()
      socketRef.current = null
      applyingRef.current = false
      inFlightRef.current = false
      pendingControlRef.current = null
      seenMessages.clear()
    }
    // The player ref is a stable imperative handle; room and user identity
    // are the actual connection keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, userId])

  const currentSession =
    session.roomId === roomId && session.userId === userId
      ? session
      : createSessionState(roomId, userId)
  const currentLatest =
    latest && latest.roomId === roomId && latest.userId === userId ? latest : null

  return {
    role: currentSession.role,
    connected: currentSession.connected,
    latency,
    members: currentSession.members,
    messages: currentSession.messages,
    error: currentSession.error,
    room: currentLatest?.room ?? null,
    state: currentLatest?.state ?? null,
    isApplying: () => applyingRef.current,
    notifyPlay: () => {
      const player = playerRef.current
      sendControl('play', player?.getTime() ?? 0)
    },
    notifyPause: () => {
      const player = playerRef.current
      sendControl('pause', player?.getTime() ?? 0)
    },
    notifySeek: (time: number) => sendControl('seek', time),
    switchEpisode: (episodeId: string) => {
      if (!canControlRef.current) {
        applyLatest(true)
        return false
      }
      const socket = socketRef.current
      if (!socket?.connected) return false
      socket.emit('room:episode', {
        episodeId,
        version: versionRef.current,
      } satisfies ApiRoomEpisodeInput)
      return true
    },
    sendChat: (text: string) => {
      const body = text.trim()
      if (!body || body.length > 200) return false
      const socket = socketRef.current
      if (socket?.connected) {
        socket.emit('room:chat', { text: body })
        return true
      }
      void sendRoomMessage(roomId, body)
        .then((message) => mergeMessages([message]))
        .catch(() => setError('聊天发送失败'))
      return true
    },
  }
}
