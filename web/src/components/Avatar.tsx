import type { CSSProperties } from 'react'
import { cx } from '../lib/format'

const PALETTE = ['#ff7aa8', '#f0b35f', '#77d8c6', '#b79cff', '#6cb8f6', '#ff9ec7', '#9fe07a']

function hashColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) | 0
  return PALETTE[Math.abs(hash) % PALETTE.length]!
}

export function Avatar({
  name,
  color,
  size = 'md',
  className,
}: {
  name: string
  color?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const tone = color || hashColor(name)
  const style = {
    background: `linear-gradient(135deg, color-mix(in srgb, ${tone} 52%, #fff), ${tone})`,
  } as CSSProperties
  const initial = name.trim().slice(0, 1).toUpperCase() || '?'
  return (
    <span
      className={cx(
        'avatar',
        size === 'sm' && 'avatar--sm',
        size === 'lg' && 'avatar--lg',
        className,
      )}
      style={style}
      title={name}
    >
      {initial}
    </span>
  )
}
