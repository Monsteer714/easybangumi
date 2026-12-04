import { useEffect, useRef, useState } from 'react'
import type { DanmakuItem } from '../../types'

interface ActiveDanmaku {
  key: string
  text: string
  color: string
  lane: number
  duration: number
}

export function DanmakuLayer({
  items,
  currentTime,
  playing,
  enabled,
}: {
  items: DanmakuItem[]
  currentTime: number
  playing: boolean
  enabled: boolean
}) {
  const [active, setActive] = useState<ActiveDanmaku[]>([])
  const shownRef = useRef(new Set<number>())
  const lastTimeRef = useRef(0)
  const bucket = Math.floor(currentTime * 2) / 2

  useEffect(() => {
    if (!enabled) {
      setActive([])
      return
    }
    if (bucket < lastTimeRef.current - 2 || bucket > lastTimeRef.current + 4) {
      shownRef.current.clear()
    }
    lastTimeRef.current = bucket

    const fresh = items.filter(
      (item) => item.time >= bucket && item.time < bucket + 0.6 && !shownRef.current.has(item.id),
    )
    if (fresh.length === 0) return

    for (const item of fresh) shownRef.current.add(item.id)
    setActive((prev) => [
      ...prev.slice(-27),
      ...fresh.map((item) => ({
        key: `${item.id}-${bucket}`,
        text: item.text,
        color: item.color || '#ffffff',
        lane: item.lane % 8,
        duration: 11 + Math.min(5, item.text.length * 0.18),
      })),
    ])
  }, [bucket, enabled, items])

  return (
    <div className={`danmaku-layer ${playing ? 'is-playing' : 'is-paused'}`} aria-hidden="true">
      {active.map((item) => (
        <span
          key={item.key}
          className="danmaku-item"
          style={{
            top: `${3.5 + item.lane * 9.8}%`,
            color: item.color,
            animationDuration: `${item.duration}s`,
          }}
          onAnimationEnd={() =>
            setActive((prev) => prev.filter((entry) => entry.key !== item.key))
          }
        >
          {item.text}
        </span>
      ))}
    </div>
  )
}
