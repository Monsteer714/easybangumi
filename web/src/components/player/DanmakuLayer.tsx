import { useEffect, useRef, useState, type RefObject } from 'react'
import type { DanmakuItem } from '../../types'

interface ActiveDanmaku {
  key: string
  text: string
  color: string
  lane: number
  duration: number
}

interface DanmakuTrackProps {
  items: DanmakuItem[]
  currentTime: number
  shownRef: RefObject<Set<number>>
  lastTimeRef: RefObject<number>
}

function DanmakuTrack({ items, currentTime, shownRef, lastTimeRef }: DanmakuTrackProps) {
  const [active, setActive] = useState<ActiveDanmaku[]>([])
  const bucket = Math.floor(currentTime * 2) / 2

  useEffect(() => {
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
  }, [bucket, items, lastTimeRef, shownRef])

  return (
    <>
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
    </>
  )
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
  const shownRef = useRef(new Set<number>())
  const lastTimeRef = useRef(0)

  return (
    <div className={`danmaku-layer ${playing ? 'is-playing' : 'is-paused'}`} aria-hidden="true">
      {enabled && (
        <DanmakuTrack
          items={items}
          currentTime={currentTime}
          shownRef={shownRef}
          lastTimeRef={lastTimeRef}
        />
      )}
    </div>
  )
}
