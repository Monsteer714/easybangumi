import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  Activity,
  Bell,
  BookMarked,
  HardDriveDownload,
  History,
  LogIn,
  LogOut,
  Moon,
  Sun,
} from 'lucide-react'
import { BangumiAccountSection } from './BangumiAccountSection'
import { LogoMark } from './Logo'
import { SearchBox } from './SearchBox'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { useToast } from '../context/ToastContext'
import { cx } from '../lib/format'

const NAV_LINKS = [
  { to: '/', label: '首页', exact: true },
  { to: '/index', label: '番剧' },
  { to: '/library', label: '追番' },
  { to: '/rooms', label: '放映室' },
  { to: '/manage', label: '入库管理' },
]

function isNavActive(to: string, pathname: string, exact?: boolean): boolean {
  if (exact) return pathname === to
  if (to === '/index') {
    return ['/index', '/watch'].some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  }
  return pathname === to || pathname.startsWith(`${to}/`)
}

const SCROLL_THRESHOLD_PX = 64

export type SiteHeaderVariant = 'overlay' | 'solid' | 'scroll'

function useScrolledPast(threshold: number, enabled: boolean): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!enabled) return () => undefined
      window.addEventListener('scroll', onStoreChange, { passive: true })
      return () => window.removeEventListener('scroll', onStoreChange)
    },
    [enabled],
  )
  const getSnapshot = useCallback(
    () => enabled && typeof window !== 'undefined' && window.scrollY > threshold,
    [enabled, threshold],
  )
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

export function SiteHeader({ variant = 'overlay' }: { variant?: SiteHeaderVariant }) {
  const location = useLocation()
  const { user } = useAuth()
  const { toast } = useToast()
  const { theme, toggleTheme } = useTheme()
  const scrolled = useScrolledPast(SCROLL_THRESHOLD_PX, variant === 'scroll')

  return (
    <header
      className={cx(
        'bh-header',
        variant === 'solid' && 'bh-header--solid',
        variant === 'scroll' && 'bh-header--scroll',
        variant === 'scroll' && scrolled && 'is-scrolled',
      )}
    >
      <div className="bh-header__inner">
        <div className="bh-header__left">
          <Link to="/" className="bh-brand" aria-label="EasyBangumi 首页">
            <LogoMark />
            <span className="bh-brand__name">EasyBangumi</span>
          </Link>
          <nav className="bh-nav" aria-label="主导航">
            {NAV_LINKS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className={cx(
                  'bh-nav__link',
                  isNavActive(item.to, location.pathname, item.exact) && 'is-active',
                )}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className="bh-header__search">
          <SearchBox variant="bili" />
        </div>

        <div className="bh-header__right">
          <AccountMenu />
          <button
            type="button"
            className="bh-tool"
            aria-label="消息"
            onClick={() => toast('暂无消息', 'info')}
          >
            <span className="bh-tool__icon">
              <Bell size={17} />
            </span>
            <span className="bh-tool__label">消息</span>
          </button>
          <button
            type="button"
            className="bh-tool"
            aria-label="动态"
            onClick={() => toast('暂无动态', 'info')}
          >
            <span className="bh-tool__icon">
              <Activity size={17} />
            </span>
            <span className="bh-tool__label">动态</span>
          </button>
          <Link to="/library" className="bh-tool" aria-label="观看历史">
            <span className="bh-tool__icon">
              <History size={17} />
            </span>
            <span className="bh-tool__label">观看历史</span>
          </Link>
          <button
            type="button"
            className="bh-tool"
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            onClick={toggleTheme}
          >
            <span className="bh-tool__icon">
              {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
            </span>
            <span className="bh-tool__label">{theme === 'dark' ? '浅色' : '深色'}</span>
          </button>
          {user?.role === 'ADMIN' && (
            <Link to="/manage" className="bh-publish">
              管理
            </Link>
          )}
        </div>
      </div>
    </header>
  )
}

function AccountMenu() {
  const { user, logout } = useAuth()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handlePointer = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  if (!user) {
    return (
      <Link to="/login" className="bh-tool" aria-label="登录">
        <span className="bh-avatar bh-avatar--guest" aria-hidden="true">
          <LogIn size={15} />
        </span>
        <span className="bh-tool__label">登录</span>
      </Link>
    )
  }

  const handleLogout = async () => {
    setOpen(false)
    try {
      await logout()
      toast('已退出登录')
    } catch {
      toast('退出请求失败，本地会话已清除', 'info')
    }
  }

  const initial = (user.name || user.username).trim().slice(0, 1).toUpperCase() || '?'
  const roleLabel = user.role === 'ADMIN' ? '管理员' : '成员'

  return (
    <div className="bh-account-wrap" ref={menuRef}>
      <button
        type="button"
        className="bh-avatar bh-avatar--button"
        aria-label={`账号菜单：${user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {initial}
      </button>
      {open && (
        <div className="bh-account-menu" role="menu">
          <div className="bh-account-menu__head">
            <strong>{user.name}</strong>
            <span>
              @{user.username} · {roleLabel}
            </span>
          </div>
          <Link
            to="/library"
            role="menuitem"
            className="bh-account-menu__item"
            onClick={() => setOpen(false)}
          >
            <BookMarked size={15} /> 我的追番
          </Link>
          {user.role === 'ADMIN' && (
            <Link
              to="/manage"
              role="menuitem"
              className="bh-account-menu__item"
              onClick={() => setOpen(false)}
            >
              <HardDriveDownload size={15} /> 入库管理
            </Link>
          )}
          <BangumiAccountSection />
          <button
            type="button"
            role="menuitem"
            className="bh-account-menu__item"
            onClick={() => void handleLogout()}
          >
            <LogOut size={15} /> 退出登录
          </button>
        </div>
      )}
    </div>
  )
}
