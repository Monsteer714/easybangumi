import { Link, Outlet, useLocation } from 'react-router-dom'
import {
  Bell,
  BookMarked,
  Clapperboard,
  Compass,
  HardDriveDownload,
  Home,
  LogIn,
  LogOut,
  Radio,
  Settings2,
} from 'lucide-react'
import { Logo, LogoMark } from './Logo'
import { SearchBox } from './SearchBox'
import { Avatar } from './Avatar'
import { useLibrary } from '../context/LibraryContext'
import { useCatalog } from '../context/CatalogContext'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { cx, episodeCode } from '../lib/format'
import { DEMO_MODE } from '../lib/runtime'

const NAV_ITEMS = [
  { to: '/', label: '首页', icon: Home, exact: true },
  { to: '/browse', label: '番剧库', icon: Compass },
  { to: '/library', label: '我的追番', icon: BookMarked },
  { to: '/rooms', label: '放映室', icon: Radio },
  { to: '/manage', label: '入库管理', icon: HardDriveDownload },
]

export function AppShell() {
  const location = useLocation()
  const { entries, stats, latestProgress } = useLibrary()
  const { items, source, isLoading } = useCatalog()
  const { user, status, logout } = useAuth()
  const { toast } = useToast()
  const airingCount = items.filter((anime) => anime.status === 'airing').length
  const displayName =
    user?.name ??
    (status === 'loading' ? '检查会话…' : status === 'unavailable' ? 'API 离线' : '未登录')
  const roleLabel = user
    ? user.role === 'ADMIN'
      ? '管理员'
      : '成员'
    : status === 'unavailable'
      ? 'API 离线'
      : '未登录'
  const avatarColor = user?.role === 'ADMIN' ? '#f2c879' : '#ff7aa8'

  const handleLogout = async () => {
    try {
      await logout()
      toast('已退出登录')
    } catch {
      toast('退出请求失败，本地会话已清除', 'info')
    }
  }

  const watching = entries
    .filter((entry) => entry.status === 'watching')
    .map((entry) => items.find((anime) => anime.slug === entry.slug))
    .filter((anime): anime is NonNullable<typeof anime> => Boolean(anime))
    .slice(0, 4)

  const isNavActive = (to: string, exact?: boolean) => {
    if (exact) return location.pathname === to
    if (to === '/browse') return ['/browse', '/anime', '/watch'].some((p) => location.pathname.startsWith(p))
    return location.pathname.startsWith(to)
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link to="/" aria-label="EasyBangumi 首页">
          <Logo />
        </Link>

        <div className="sidebar__scroll">
          <nav className="nav-group" aria-label="主导航">
            <div className="nav-group__label">Explore</div>
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = isNavActive(item.to, item.exact)
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cx('nav-link', active && 'is-active')}
                >
                  <Icon />
                  <span>{item.label}</span>
                  {item.to === '/library' && stats.watching > 0 && (
                    <span className="nav-link__badge">{stats.watching}</span>
                  )}
                  {item.to === '/rooms' && <span className="nav-link__live" />}
                </Link>
              )
            })}
          </nav>

          <div className="nav-group">
            <div className="nav-group__label">本季在追</div>
            <div className="side-watching">
              {watching.map((anime) => {
                const progress = latestProgress(anime.slug)
                return (
                  <Link
                    key={anime.slug}
                    to={`/anime/${anime.slug}`}
                    className="side-watching__item"
                  >
                    <img className="side-watching__cover" src={anime.cover} alt="" />
                    <span className="side-watching__body">
                      <span className="side-watching__title">{anime.title}</span>
                      <span className="side-watching__meta">
                        {progress ? `${episodeCode(progress.episode)} · 继续` : '尚未开看'}
                      </span>
                    </span>
                  </Link>
                )
              })}
              {watching.length === 0 && (
                <p className="side-watching__empty">还没有在追的番，去番剧库逛逛。</p>
              )}
            </div>
          </div>

          <div className="nav-group">
            <div className="nav-group__label">本季在播 · {airingCount} 部</div>
            <Link to="/rooms" className="sidebar__promo">
              <span className="sidebar__promo-icon">
                <Clapperboard size={16} />
              </span>
              <span>
                <strong>创建放映室</strong>
                <small>同步播放进度</small>
              </span>
            </Link>
          </div>
        </div>

        <div className="sidebar__footer">
          <div className="storage-card">
            <div className="storage-card__row">
              <span>媒体库空间</span>
              <strong>{DEMO_MODE ? '2.4 / 8 TB' : '—'}</strong>
            </div>
            <div className="storage-card__bar">
              <span style={{ width: DEMO_MODE ? '31%' : '0%' }} />
            </div>
          </div>
          <div className="sidebar__account">
            <Link to={user ? '/library' : '/login'} className="profile-row">
              <Avatar name={displayName} color={avatarColor} />
              <span className="profile-row__body">
                <span className="profile-row__name">{displayName}</span>
                <span className="profile-row__meta">{roleLabel}</span>
              </span>
              <Settings2 size={15} className="profile-row__action" />
            </Link>
            {user && (
              <button
                type="button"
                className="icon-btn sidebar__logout"
                aria-label="退出登录"
                onClick={() => void handleLogout()}
              >
                <LogOut size={15} />
              </button>
            )}
          </div>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <Link to="/" className="topbar__mobile-brand" aria-label="EasyBangumi 首页">
            <LogoMark />
          </Link>
          <SearchBox />
          <div className="topbar__spacer" />
          <div className="topbar__right">
            <Link to="/rooms" className="topbar__live">
              <i />
              <span>同步放映中</span>
            </Link>
            <button
              type="button"
              className="icon-btn"
              aria-label="通知"
              onClick={() =>
                toast(
                  DEMO_MODE
                    ? '暂时没有新提醒，今晚 23:00 有 2 部更新'
                    : '通知功能尚未接入',
                  'info',
                )
              }
            >
              <Bell size={17} />
              <span className="icon-btn__dot" />
            </button>
            {user ? (
              <>
                <Link to="/library" aria-label="个人追番">
                  <Avatar name={displayName} color={avatarColor} />
                </Link>
                <button
                  type="button"
                  className="topbar__logout"
                  aria-label="退出登录"
                  onClick={() => void handleLogout()}
                >
                  <LogOut size={16} />
                </button>
              </>
            ) : (
              <Link to="/login" className="topbar__login">
                <LogIn size={15} /> 登录
              </Link>
            )}
          </div>
        </header>

        {!isLoading && source === 'unavailable' && (
          <div className="catalog-banner" role="status">
            目录 API 暂不可达，页面不会用演示数据代替。请确认后端已启动。
          </div>
        )}

        <Outlet />
      </div>

      <nav className="mobile-nav" aria-label="移动端导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const active = isNavActive(item.to, item.exact)
          return (
            <Link key={item.to} to={item.to} className={cx('mobile-nav__item', active && 'is-active')}>
              <Icon />
              <span>{item.label}</span>
            </Link>
          )
        })}
      </nav>

    </div>
  )
}
