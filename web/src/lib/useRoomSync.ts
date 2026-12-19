import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ChatMessage } from '../types'
import { initialChat } from '../data/mock'
import type { VideoPlayerHandle } from '../components/player/VideoPlayer'

type Role = 'connecting' | 'host' | 'guest' | 'solo'

type SyncMessage =
  | { type: 'hello'; sender: string }
  | { type: 'welcome'; sender: string }
  | { type: 'state'; sender: string; time: number; paused: boolean; at: number }
  | { type: 'control'; sender: string; action: 'play' | 'pause' | 'seek'; time: number }
  | { type: 'episode'; sender: string; episode: number; time: number; playing: boolean }
  | { type: 'chat'; sender: string; message: ChatMessage }

export interface RemoteEpisodeEvent {
  episode: number
  time: number
  playing: boolean
}

interface HostLock {
  id: string
  ts: number
}

function initialRoleFor(roomId: string, clientId: string): Role {
  try {
    const raw = window.localStorage.getItem(`fanyu.room.host.${roomId}`)
    if (raw) {
      const lock = JSON.parse(raw) as Partial<HostLock> | null
      if (
        lock &&
        typeof lock.id === 'string' &&
        typeof lock.ts === 'number' &&
        lock.id !== clientId &&
        Date.now() - lock.ts < 9000
      ) {
        return 'guest'
      }
    }
  } catch {
    // Private mode or malformed lock: fall back to claiming host locally.
  }
  return 'host'
}

/**
 * 前端同步演练：
 * - 同一浏览器的多个标签通过 BroadcastChannel 交换控制事件与聊天；
 * - 主持人每 2.2 秒广播一次权威时间轴，访客按 0.8s 阈值纠偏；
 * - 生产环境把 postMessage 换成 WebSocket 即可，上层组件无需改动。
 */
export function useRoomSync(
  roomId: string,
  playerRef: RefObject<VideoPlayerHandle | null>,
  seedMessages: ChatMessage[] = initialChat,
  onRemoteEpisode?: (event: RemoteEpisodeEvent) => void,
) {
  const [clientId] = useState(() => `tab-${Math.random().toString(36).slice(2, 9)}`)
  const [role, setRole] = useState<Role>(() => initialRoleFor(roomId, clientId))
  const [latency, setLatency] = useState(48)
  const [messages, setMessages] = useState<ChatMessage[]>(seedMessages)
  const roleRef = useRef<Role>(role)
  const channelRef = useRef<BroadcastChannel | null>(null)
  const applyingRef = useRef(false)
  const guardTimerRef = useRef<number | null>(null)
  const onRemoteEpisodeRef = useRef(onRemoteEpisode)

  useEffect(() => {
    onRemoteEpisodeRef.current = onRemoteEpisode
  }, [onRemoteEpisode])

  useEffect(() => {
    let active = true
    const hostKey = `fanyu.room.host.${roomId}`
    let channel: BroadcastChannel | null = null
    const applyRole = (next: Role) => {
      roleRef.current = next
      setRole(next)
    }
    const deferRole = (next: Role) => {
      roleRef.current = next
      queueMicrotask(() => {
        if (active) setRole(next)
      })
    }

    try {
      channel = new BroadcastChannel(`fanyu-room-${roomId}`)
    } catch {
      deferRole('solo')
      return () => {
        active = false
      }
    }
    channelRef.current = channel

    const readLock = (): HostLock | null => {
      try {
        const raw = window.localStorage.getItem(hostKey)
        return raw ? (JSON.parse(raw) as HostLock) : null
      } catch {
        return null
      }
    }

    const claimHost = () => {
      try {
        window.localStorage.setItem(hostKey, JSON.stringify({ id: clientId, ts: Date.now() }))
        return readLock()?.id === clientId
      } catch {
        return false
      }
    }

    const currentLock = readLock()
    if (
      roleRef.current === 'host' &&
      currentLock &&
      currentLock.id !== clientId &&
      Date.now() - currentLock.ts < 9000
    ) {
      deferRole('guest')
    } else if (roleRef.current === 'host' && !claimHost()) {
      deferRole('guest')
    }

    const releaseHost = () => {
      const lock = readLock()
      if (roleRef.current !== 'host' || lock?.id !== clientId) return
      try {
        window.localStorage.removeItem(hostKey)
      } catch {
        // ignore
      }
    }
    window.addEventListener('pagehide', releaseHost)

    const broadcastState = () => {
      const player = playerRef.current
      if (!player) return
      channel?.postMessage({
        type: 'state',
        sender: clientId,
        time: player.getTime(),
        paused: player.isPaused(),
        at: Date.now(),
      } satisfies SyncMessage)
    }

    const applyRemote = (fn: () => void, guardMs = 320) => {
      applyingRef.current = true
      if (guardTimerRef.current) window.clearTimeout(guardTimerRef.current)
      guardTimerRef.current = window.setTimeout(() => {
        applyingRef.current = false
      }, guardMs)
      fn()
    }

    channel.onmessage = (event: MessageEvent<SyncMessage>) => {
      const data = event.data
      if (!data || data.sender === clientId) return
      const player = playerRef.current

      if (data.type === 'hello' && roleRef.current === 'host') {
        channel?.postMessage({ type: 'welcome', sender: clientId } satisfies SyncMessage)
        broadcastState()
        return
      }

      if (data.type === 'episode') {
        applyRemote(
          () =>
            onRemoteEpisodeRef.current?.({
              episode: data.episode,
              time: data.time,
              playing: data.playing,
            }),
          600,
        )
        return
      }

      if (data.type === 'state' && roleRef.current === 'guest' && player) {
        const drift = data.time - player.getTime()
        setLatency(Math.max(12, Math.round(Math.abs(drift) * 1000)))
        if (Math.abs(drift) > 0.8) {
          applyRemote(() => player.seek(data.time))
        }
        if (data.paused && !player.isPaused()) {
          applyRemote(() => player.pause())
        } else if (!data.paused && player.isPaused()) {
          applyRemote(() => player.play())
        }
        return
      }

      if (data.type === 'control' && player) {
        if (data.action === 'play') applyRemote(() => player.play())
        if (data.action === 'pause') applyRemote(() => player.pause())
        if (data.action === 'seek') applyRemote(() => player.seek(data.time))
        return
      }

      if (data.type === 'chat') {
        setMessages((prev) => [...prev, { ...data.message, self: false }].slice(-120))
      }
    }

    channel.postMessage({ type: 'hello', sender: clientId } satisfies SyncMessage)

    const heartbeat = window.setInterval(() => {
      if (roleRef.current === 'host') {
        const lock = readLock()
        if (lock && lock.id !== clientId && Date.now() - lock.ts < 9000) {
          applyRole('guest')
          return
        }
        if (!claimHost()) {
          applyRole('guest')
          return
        }
        broadcastState()
        return
      }
      if (roleRef.current === 'guest') {
        const lock = readLock()
        if (!lock || Date.now() - lock.ts > 10_000) {
          if (claimHost()) {
            applyRole('host')
            broadcastState()
          }
        }
      }
    }, 2200)

    return () => {
      active = false
      channel?.close()
      channelRef.current = null
      window.clearInterval(heartbeat)
      window.removeEventListener('pagehide', releaseHost)
      if (guardTimerRef.current) window.clearTimeout(guardTimerRef.current)
      releaseHost()
    }
  }, [roomId, clientId, playerRef])

  const post = (message: SyncMessage) => {
    channelRef.current?.postMessage(message)
  }

  const notifyPlay = () => {
    if (applyingRef.current) return
    post({
      type: 'control',
      sender: clientId,
      action: 'play',
      time: playerRef.current?.getTime() ?? 0,
    })
  }

  const notifyPause = () => {
    if (applyingRef.current) return
    post({
      type: 'control',
      sender: clientId,
      action: 'pause',
      time: playerRef.current?.getTime() ?? 0,
    })
  }

  const notifySeek = (time: number) => {
    if (applyingRef.current) return
    post({ type: 'control', sender: clientId, action: 'seek', time })
  }

  const notifyEpisode = (episode: number, playing: boolean) => {
    post({ type: 'episode', sender: clientId, episode, time: 0, playing })
  }

  const sendChat = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const message: ChatMessage = {
      id: `${clientId}-${Date.now()}`,
      author: '阿屿',
      color: '#ff7aa8',
      text: trimmed,
      time: Date.now(),
      self: true,
    }
    setMessages((prev) => [...prev, message].slice(-120))
    post({ type: 'chat', sender: clientId, message })
  }

  return {
    role,
    latency,
    messages,
    sendChat,
    notifyPlay,
    notifyPause,
    notifySeek,
    notifyEpisode,
    isApplying: () => applyingRef.current,
  }
}
