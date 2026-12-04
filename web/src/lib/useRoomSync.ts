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
  | { type: 'chat'; sender: string; message: ChatMessage }

interface HostLock {
  id: string
  ts: number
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
) {
  const [role, setRole] = useState<Role>('connecting')
  const [latency, setLatency] = useState(48)
  const [messages, setMessages] = useState<ChatMessage[]>(seedMessages)
  const roleRef = useRef<Role>('connecting')
  const channelRef = useRef<BroadcastChannel | null>(null)
  const applyingRef = useRef(false)
  const guardTimerRef = useRef<number | null>(null)
  const clientIdRef = useRef(`tab-${Math.random().toString(36).slice(2, 9)}`)

  const changeRole = (next: Role) => {
    roleRef.current = next
    setRole(next)
  }

  useEffect(() => {
    const hostKey = `fanyu.room.host.${roomId}`
    const clientId = clientIdRef.current
    let channel: BroadcastChannel | null = null

    try {
      channel = new BroadcastChannel(`fanyu-room-${roomId}`)
    } catch {
      changeRole('solo')
      return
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
    if (currentLock && currentLock.id !== clientId && Date.now() - currentLock.ts < 9000) {
      changeRole('guest')
    } else if (claimHost()) {
      changeRole('host')
    } else {
      changeRole('guest')
    }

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
        try {
          window.localStorage.setItem(hostKey, JSON.stringify({ id: clientId, ts: Date.now() }))
        } catch {
          // ignore
        }
        broadcastState()
        return
      }
      if (roleRef.current === 'guest') {
        const lock = readLock()
        if (!lock || Date.now() - lock.ts > 10_000) {
          if (claimHost()) {
            changeRole('host')
            broadcastState()
          }
        }
      }
    }, 2200)

    return () => {
      channel?.close()
      channelRef.current = null
      window.clearInterval(heartbeat)
      if (guardTimerRef.current) window.clearTimeout(guardTimerRef.current)
      const lock = readLock()
      if (roleRef.current === 'host' && lock?.id === clientId) {
        try {
          window.localStorage.removeItem(hostKey)
        } catch {
          // ignore
        }
      }
    }
    // playerRef 是稳定的 ref 容器，不需要作为依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId])

  const post = (message: SyncMessage) => {
    channelRef.current?.postMessage(message)
  }

  const notifyPlay = () => {
    if (applyingRef.current) return
    post({
      type: 'control',
      sender: clientIdRef.current,
      action: 'play',
      time: playerRef.current?.getTime() ?? 0,
    })
  }

  const notifyPause = () => {
    if (applyingRef.current) return
    post({
      type: 'control',
      sender: clientIdRef.current,
      action: 'pause',
      time: playerRef.current?.getTime() ?? 0,
    })
  }

  const notifySeek = (time: number) => {
    if (applyingRef.current) return
    post({ type: 'control', sender: clientIdRef.current, action: 'seek', time })
  }

  const sendChat = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const message: ChatMessage = {
      id: `${clientIdRef.current}-${Date.now()}`,
      author: '阿屿',
      color: '#ff7aa8',
      text: trimmed,
      time: Date.now(),
      self: true,
    }
    setMessages((prev) => [...prev, message].slice(-120))
    post({ type: 'chat', sender: clientIdRef.current, message })
  }

  return {
    role,
    latency,
    messages,
    sendChat,
    notifyPlay,
    notifyPause,
    notifySeek,
    isApplying: () => applyingRef.current,
  }
}
