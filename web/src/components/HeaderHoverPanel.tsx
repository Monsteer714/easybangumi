import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { cx } from '../lib/format'

const CLOSE_DELAY_MS = 150

interface HeaderHoverPanelProps {
  to: string
  label: string
  icon: ReactNode
  children: ReactNode
  panelClassName?: string
}

/**
 * Header tool link that reveals a preview panel on hover or keyboard focus.
 * Clicking the link always navigates to the standalone page; touch layouts
 * hide the panel and rely on that navigation.
 */
export function HeaderHoverPanel({
  to,
  label,
  icon,
  children,
  panelClassName,
}: HeaderHoverPanelProps) {
  const location = useLocation()
  const [panel, setPanel] = useState({ open: false, pathname: location.pathname })
  const open = panel.open && panel.pathname === location.pathname
  const closeTimer = useRef<number | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const panelId = useId()

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])

  const openPanel = useCallback(() => {
    cancelClose()
    setPanel({ open: true, pathname: location.pathname })
  }, [cancelClose, location.pathname])

  const closePanel = useCallback(() => {
    cancelClose()
    setPanel({ open: false, pathname: location.pathname })
  }, [cancelClose, location.pathname])

  const scheduleClose = useCallback(() => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setPanel((current) => ({ ...current, open: false }))
    }, CLOSE_DELAY_MS)
  }, [cancelClose])

  useEffect(() => cancelClose, [cancelClose])

  return (
    <div
      className="bh-tool-wrap"
      ref={wrapRef}
      onMouseEnter={openPanel}
      onMouseLeave={scheduleClose}
      onFocus={openPanel}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null
        if (!next || !wrapRef.current?.contains(next)) closePanel()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') closePanel()
      }}
    >
      <Link
        to={to}
        className="bh-tool"
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={panelId}
      >
        <span className="bh-tool__icon">{icon}</span>
        <span className="bh-tool__label">{label}</span>
      </Link>
      {open && (
        <div
          id={panelId}
          className={cx('bh-panel', panelClassName)}
          role="region"
          aria-label={`${label}预览`}
        >
          {children}
        </div>
      )}
    </div>
  )
}
