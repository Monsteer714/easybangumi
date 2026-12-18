import { useEffect, useState } from 'react'

export function useWideViewport(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 921px)').matches
      : true,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 921px)')
    const update = () => setWide(media.matches)
    update()
    if (typeof media.addEventListener === 'function') media.addEventListener('change', update)
    else media.addListener?.(update)
    return () => {
      if (typeof media.removeEventListener === 'function')
        media.removeEventListener('change', update)
      else media.removeListener?.(update)
    }
  }, [])
  return wide
}
