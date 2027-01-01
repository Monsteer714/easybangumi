import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Link, useLocation } from 'react-router-dom'
import { cx } from '../lib/format'

const LEAVE_DELAY_MS = 120
const FADE_MS = 160

interface HoverPanelCoordinator {
  activeId: string | null
  closing: boolean
  open: (id: string) => void
  close: (id: string) => void
  cancelPending: (id: string) => void
}

interface VisualState {
  id: string | null
  closing: boolean
  pathname: string
}

const HoverPanelContext = createContext<HoverPanelCoordinator | null>(null)

function useReducedMotionRef() {
  const reduced = useRef(false)
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return
    reduced.current = query.matches
    const handleChange = (event: MediaQueryListEvent) => {
      reduced.current = event.matches
    }
    query.addEventListener?.('change', handleChange)
    return () => query.removeEventListener?.('change', handleChange)
  }, [])
  return reduced
}

function useHoverPanelCoordinator(pathname: string): HoverPanelCoordinator {
  const [visual, setVisual] = useState<VisualState>({
    id: null,
    closing: false,
    pathname,
  })
  const visualRef = useRef(visual)
  const pendingRef = useRef<string | null>(null)
  const fadeTimerRef = useRef<number | null>(null)
  const reducedMotionRef = useReducedMotionRef()

  const commit = useCallback((next: VisualState) => {
    visualRef.current = next
    setVisual(next)
  }, [])

  const clearFadeTimer = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current)
      fadeTimerRef.current = null
    }
  }, [])

  const finishClose = useCallback(() => {
    fadeTimerRef.current = null
    const pending = pendingRef.current
    pendingRef.current = null
    const path = visualRef.current.pathname
    commit(
      pending
        ? { id: pending, closing: false, pathname: path }
        : { id: null, closing: false, pathname: path },
    )
  }, [commit])

  const beginClose = useCallback(() => {
    clearFadeTimer()
    if (reducedMotionRef.current) {
      finishClose()
      return
    }
    fadeTimerRef.current = window.setTimeout(finishClose, FADE_MS)
  }, [clearFadeTimer, finishClose, reducedMotionRef])

  const currentAt = useCallback((): VisualState => {
    const stored = visualRef.current
    return stored.pathname === pathname ? stored : { id: null, closing: false, pathname }
  }, [pathname])

  const open = useCallback(
    (id: string) => {
      const current = currentAt()
      if (current.id === id) {
        pendingRef.current = null
        clearFadeTimer()
        if (current.closing) commit({ id, closing: false, pathname })
        return
      }
      if (current.id === null) {
        pendingRef.current = null
        clearFadeTimer()
        commit({ id, closing: false, pathname })
        return
      }
      // Another panel is visible or fading out: wait for it to finish leaving
      // before mounting the requested panel (mutual exclusion in both directions).
      pendingRef.current = id
      if (!current.closing) {
        commit({ id: current.id, closing: true, pathname })
        beginClose()
      }
    },
    [beginClose, clearFadeTimer, commit, currentAt, pathname],
  )

  const close = useCallback(
    (id: string) => {
      if (pendingRef.current === id) pendingRef.current = null
      const current = currentAt()
      if (current.id !== id || current.closing) return
      commit({ id, closing: true, pathname })
      beginClose()
    },
    [beginClose, commit, currentAt, pathname],
  )

  const cancelPending = useCallback((id: string) => {
    if (pendingRef.current === id) pendingRef.current = null
  }, [])

  useEffect(() => clearFadeTimer, [clearFadeTimer])

  const activeId = visual.pathname === pathname ? visual.id : null
  const closing = activeId !== null && visual.closing
  return useMemo(
    () => ({ activeId, closing, open, close, cancelPending }),
    [activeId, closing, open, close, cancelPending],
  )
}

export function HeaderHoverPanelGroup({ children }: { children: ReactNode }) {
  const location = useLocation()
  const coordinator = useHoverPanelCoordinator(location.pathname)
  return <HoverPanelContext.Provider value={coordinator}>{children}</HoverPanelContext.Provider>
}

interface HeaderHoverPanelProps {
  to: string
  label: string
  icon: ReactNode
  children: ReactNode
  panelClassName?: string
}

/**
 * Header tool link that reveals a preview panel on hover or keyboard focus.
 * Panels fade in/out and any panel group only shows one panel at a time: the
 * previous panel must finish fading out before the next one mounts.
 */
export function HeaderHoverPanel({
  to,
  label,
  icon,
  children,
  panelClassName,
}: HeaderHoverPanelProps) {
  const location = useLocation()
  const group = useContext(HoverPanelContext)
  const fallback = useHoverPanelCoordinator(location.pathname)
  const coordinator = group ?? fallback
  const key = to
  const mounted = coordinator.activeId === key
  const closing = mounted && coordinator.closing
  const visible = mounted && !closing
  const graceTimer = useRef<number | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const panelId = useId()

  const clearGrace = useCallback(() => {
    if (graceTimer.current !== null) {
      window.clearTimeout(graceTimer.current)
      graceTimer.current = null
    }
  }, [])

  useEffect(() => clearGrace, [clearGrace])

  const handleEnter = () => {
    clearGrace()
    coordinator.open(key)
  }

  const handleLeave = () => {
    clearGrace()
    coordinator.cancelPending(key)
    graceTimer.current = window.setTimeout(() => {
      graceTimer.current = null
      coordinator.close(key)
    }, LEAVE_DELAY_MS)
  }

  return (
    <div
      className="bh-tool-wrap"
      ref={wrapRef}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={handleEnter}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null
        if (!next || !wrapRef.current?.contains(next)) {
          clearGrace()
          coordinator.close(key)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          clearGrace()
          coordinator.close(key)
        }
      }}
    >
      <Link
        to={to}
        className="bh-tool"
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={visible}
        aria-controls={mounted ? panelId : undefined}
      >
        <span className="bh-tool__icon">{icon}</span>
        <span className="bh-tool__label">{label}</span>
      </Link>
      {mounted && (
        <div
          id={panelId}
          className={cx('bh-panel', closing && 'is-closing', panelClassName)}
          role="region"
          aria-label={`${label}预览`}
          aria-hidden={closing || undefined}
          inert={closing || undefined}
        >
          {children}
        </div>
      )}
    </div>
  )
}
