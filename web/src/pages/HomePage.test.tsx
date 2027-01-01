import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomePage } from './HomePage'
import { mapCatalogItems } from '../data/apiCatalog'
import { ThemeProvider } from '../context/ThemeContext'
import { makeAnime, makeApiAnime, makeLocalEntry, makeProgress } from '../test/factories'

interface LibraryState {
  entries: ReturnType<typeof makeLocalEntry>[]
  progress: Map<string, ReturnType<typeof makeProgress>>
  followed: boolean
  toggleFollow: ReturnType<typeof vi.fn>
  isFollowed: ReturnType<typeof vi.fn>
}

interface AuthState {
  user: { id: string; username: string; name: string; role: 'ADMIN' | 'MEMBER' } | null
  status: 'authenticated' | 'anonymous' | 'loading' | 'unavailable'
  logout: ReturnType<typeof vi.fn>
}

const library = vi.hoisted<LibraryState>(() => ({
  entries: [],
  progress: new Map(),
  followed: false,
  toggleFollow: vi.fn(),
  isFollowed: vi.fn(),
}))

const catalog = vi.hoisted(() => ({
  items: [] as ReturnType<typeof makeAnime>[],
  isLoading: false,
  source: 'api',
  refresh: vi.fn(),
}))

const auth = vi.hoisted<AuthState>(() => ({
  user: null,
  status: 'anonymous',
  logout: vi.fn(),
}))

const toast = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    entries: library.entries,
    latestProgress: (slug: string) => library.progress.get(slug),
    toggleFollow: library.toggleFollow,
    isFollowed: library.isFollowed,
  }),
}))

vi.mock('../context/CatalogContext', () => ({
  useCatalog: () => ({
    items: catalog.items,
    isLoading: catalog.isLoading,
    source: catalog.source,
    refresh: catalog.refresh,
  }),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: auth.user,
    status: auth.status,
    logout: auth.logout,
  }),
}))

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ toast: toast.toast }),
}))

function renderHome() {
  return render(
    <MemoryRouter>
      <ThemeProvider>
        <HomePage />
      </ThemeProvider>
    </MemoryRouter>,
  )
}

function cardFor(title: string): HTMLElement {
  const categories = screen.getByRole('region', { name: '番剧分类' })
  const article = within(categories).getByText(title).closest('article')
  if (!article) throw new Error(`Missing category card for ${title}`)
  return article
}

beforeEach(() => {
  library.entries = []
  library.progress = new Map()
  library.followed = false
  library.toggleFollow.mockReset()
  library.isFollowed.mockReset()
  library.isFollowed.mockReturnValue(false)
  library.toggleFollow.mockReturnValue(true)
  catalog.items = []
  catalog.isLoading = false
  catalog.source = 'api'
  catalog.refresh.mockReset()
  catalog.refresh.mockResolvedValue(undefined)
  auth.user = null
  auth.status = 'anonymous'
  auth.logout.mockReset()
  auth.logout.mockResolvedValue(undefined)
  toast.toast.mockReset()
  window.localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('HomePage', () => {
  it('renders the Bilibili-style header with mapped navigation and utility actions', () => {
    renderHome()

    expect(screen.getByRole('link', { name: 'EasyBangumi 首页' })).toHaveAttribute('href', '/')
    const nav = screen.getByRole('navigation', { name: '主导航' })
    const navEntries: Array<[string, string]> = [
      ['首页', '/'],
      ['番剧', '/index'],
      ['追番', '/library'],
      ['放映室', '/rooms'],
      ['入库管理', '/manage'],
    ]
    for (const [label, href] of navEntries) {
      expect(within(nav).getByRole('link', { name: label })).toHaveAttribute('href', href)
    }
    expect(within(nav).getByRole('link', { name: '首页' })).toHaveClass('is-active')

    expect(screen.getByRole('link', { name: '动态' })).toHaveAttribute('href', '/activity')
    expect(screen.getByRole('link', { name: '历史' })).toHaveAttribute('href', '/history')
    expect(screen.queryByRole('link', { name: '观看历史' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '登录' })).toHaveAttribute('href', '/login')
    expect(screen.queryByRole('button', { name: '消息' })).not.toBeInTheDocument()
    expect(screen.queryByText('消息')).not.toBeInTheDocument()
  })

  it('uses the scroll-aware header on desktop and keeps the overlay on mobile', () => {
    let wide = true
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(min-width: 921px)' && wide,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))

    const desktop = renderHome()
    expect(document.querySelector('.bh-header')).toHaveClass('bh-header--scroll')
    expect(document.querySelector('.bh-header')).not.toHaveClass('bh-header--solid')
    desktop.unmount()

    wide = false
    renderHome()
    const mobileHeader = document.querySelector('.bh-header')
    expect(mobileHeader).not.toHaveClass('bh-header--scroll')
    expect(mobileHeader).not.toHaveClass('bh-header--solid')
  })

  it('keeps the header search as a plain keyword input without a dropdown', () => {
    catalog.items = [makeAnime({ slug: 'searchable', title: '搜索目标' })]
    renderHome()

    const input = screen.getByRole('textbox', { name: '搜索番剧' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '搜索目标' } })

    expect(screen.queryByText('番剧速览')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /按回车搜索/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '搜索' })).toBeInTheDocument()
  })

  it('shows catalog-hot banners sorted by rating and switches from the thumbnail strip', () => {
    catalog.items = [
      makeAnime({ slug: 'a', title: 'A 番', rating: 8.1, rank: 5 }),
      makeAnime({ slug: 'b', title: 'B 番', rating: 9.5, rank: 2 }),
      makeAnime({ slug: 'c', title: 'C 番', rating: 9.0, rank: 1 }),
      makeAnime({ slug: 'zero', title: '无分番', rating: 0, rank: null }),
    ]
    renderHome()

    expect(screen.getByRole('heading', { level: 1, name: 'B 番' })).toBeInTheDocument()
    expect(screen.getByText('★ 9.5')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /B 番/ })).toHaveAttribute('href', '/watch/b/1')
    const thumbs = screen.getAllByRole('button', { name: /^切换至 / })
    expect(thumbs.map((thumb) => thumb.getAttribute('aria-label'))).toEqual([
      '切换至 B 番',
      '切换至 C 番',
      '切换至 A 番',
      '切换至 无分番',
    ])
    expect(thumbs[0]).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: '切换至 A 番' }))
    expect(screen.getByRole('heading', { level: 1, name: 'A 番' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '切换至 A 番' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('uses the native banner cover in the hero and falls back to the catalog cover', () => {
    catalog.items = [
      makeAnime({
        slug: 'a',
        title: 'A 番',
        cover: '/media/covers/a.jpg',
        bannerCover: '/media/covers/a-banner.jpg',
      }),
    ]
    const { container } = renderHome()
    const heroBackground = container.querySelector<HTMLImageElement>('.bh-hero__bg')
    const heroBlur = container.querySelector<HTMLImageElement>('.bh-hero__bg-blur')
    if (!heroBackground || !heroBlur) throw new Error('Missing hero cover image')

    expect(heroBackground.getAttribute('src')).toBe('/media/covers/a-banner.jpg')
    expect(heroBlur.getAttribute('src')).toBe('/media/covers/a-banner.jpg')
    expect(container.querySelector('.bh-hero__thumb img')).toHaveAttribute(
      'src',
      '/media/covers/a.jpg',
    )

    fireEvent.error(heroBackground)
    expect(container.querySelector('.bh-hero__bg')).toHaveAttribute('src', '/media/covers/a.jpg')
    expect(container.querySelector('.bh-hero__bg-blur')).toHaveAttribute(
      'src',
      '/media/covers/a.jpg',
    )
  })

  it('renders the mapped API native banner cover in the hero', () => {
    catalog.items = mapCatalogItems([
      makeApiAnime({
        slug: 'a',
        titleCn: 'A 番',
        coverPath: '/media/covers/a.jpg',
        bannerCoverPath: '/media/covers/a-banner.jpg',
      }),
    ])
    const { container } = renderHome()
    const heroBackground = container.querySelector<HTMLImageElement>('.bh-hero__bg')
    const heroBlur = container.querySelector<HTMLImageElement>('.bh-hero__bg-blur')

    expect(heroBackground?.getAttribute('src')).toBe('/media/covers/a-banner.jpg')
    expect(heroBlur?.getAttribute('src')).toBe('/media/covers/a-banner.jpg')
  })

  it('limits the strip to seven banners and breaks rating ties by rank', () => {
    catalog.items = Array.from({ length: 9 }, (_, index) =>
      makeAnime({
        slug: `anime-${index}`,
        title: `番剧 ${index}`,
        rating: index === 8 ? 0 : 8,
        rank: index === 7 ? null : 9 - index,
      }),
    )
    renderHome()

    const thumbs = screen.getAllByRole('button', { name: /^切换至 / })
    expect(thumbs).toHaveLength(7)
    const labels = thumbs.map((thumb) => thumb.getAttribute('aria-label'))
    expect(labels[0]).toBe('切换至 番剧 6')
    expect(labels[6]).toBe('切换至 番剧 0')
    expect(labels).not.toContain('切换至 番剧 8')
    expect(labels).not.toContain('切换至 番剧 7')
  })

  it('auto-advances the banner, pauses on hover, and toggles follow', () => {
    vi.useFakeTimers()
    catalog.items = [
      makeAnime({ slug: 'b', title: 'B 番', rating: 9.5, rank: 1 }),
      makeAnime({ slug: 'c', title: 'C 番', rating: 9.0, rank: 2 }),
    ]
    library.isFollowed.mockReturnValue(false)
    library.toggleFollow.mockReturnValue(true)
    const firstRender = renderHome()

    const hero = screen.getByRole('region', { name: '精选番剧' })
    expect(screen.getByRole('heading', { level: 1, name: 'B 番' })).toBeInTheDocument()

    fireEvent.mouseEnter(hero)
    expect(hero).toHaveClass('is-paused')
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.getByRole('heading', { level: 1, name: 'B 番' })).toBeInTheDocument()

    fireEvent.mouseLeave(hero)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.getByRole('heading', { level: 1, name: 'C 番' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '追番' }))
    expect(library.toggleFollow).toHaveBeenCalledWith('c')
    expect(toast.toast).toHaveBeenCalledWith('已加入追番')
    firstRender.unmount()

    library.isFollowed.mockReturnValue(true)
    library.toggleFollow.mockReturnValue(false)
    renderHome()
    const followedButton = screen.getByRole('button', { name: '取消追番' })
    expect(followedButton).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(followedButton)
    expect(library.toggleFollow).toHaveBeenCalledWith('b')
    expect(toast.toast).toHaveBeenCalledWith('已取消追番')
  })

  it('renders category cards linked to existing browse filters, genres, and years', () => {
    catalog.items = [
      makeAnime({ slug: 'one', year: 2025, genres: ['奇幻', '冒险'] }),
      makeAnime({ slug: 'two', year: 2024, genres: ['奇幻', '治愈'] }),
    ]
    renderHome()

    const indexCard = cardFor('番剧索引')
    expect(within(indexCard).getByRole('link', { name: /番剧索引/ })).toHaveAttribute(
      'href',
      '/index',
    )
    expect(within(indexCard).getByRole('link', { name: '全部番剧' })).toHaveAttribute(
      'href',
      '/index',
    )
    expect(within(indexCard).getByRole('link', { name: '连载中' })).toHaveAttribute(
      'href',
      '/index?status=airing',
    )
    expect(within(indexCard).getByRole('link', { name: '已完结' })).toHaveAttribute(
      'href',
      '/index?status=finished',
    )
    expect(within(indexCard).getByRole('link', { name: '我的追番' })).toHaveAttribute(
      'href',
      '/library',
    )

    const genreCard = cardFor('类型风格')
    const genreLinks = within(genreCard).getAllByRole('link')
    expect(genreLinks).toHaveLength(7)
    expect(within(genreCard).getByRole('link', { name: '奇幻' })).toHaveAttribute(
      'href',
      `/index?q=${encodeURIComponent('奇幻')}`,
    )
    expect(
      within(genreCard)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(expect.arrayContaining(['奇幻', '冒险', '治愈']))

    const yearCard = cardFor('首播时间')
    expect(within(yearCard).getByRole('link', { name: '2025' })).toHaveAttribute(
      'href',
      '/index?year=2025',
    )
    expect(within(yearCard).getByRole('link', { name: '2018' })).toHaveAttribute(
      'href',
      '/index?year=2018',
    )
  })

  it('lists watching entries with cover, title, progress, and correct destinations', () => {
    catalog.items = [
      makeAnime({ slug: 'a', title: 'A 番', rating: 8.1 }),
      makeAnime({ slug: 'b', title: 'B 番', rating: 9.5 }),
      makeAnime({ slug: 'c', title: 'C 番', rating: 9.0 }),
      makeAnime({ slug: 'd', title: 'D 番', rating: 8.8 }),
    ]
    library.entries = [
      makeLocalEntry({ slug: 'a', status: 'watching', addedAt: 100 }),
      makeLocalEntry({ slug: 'b', status: 'watching', addedAt: 200 }),
      makeLocalEntry({ slug: 'c', status: 'wish', addedAt: 300 }),
      makeLocalEntry({ slug: 'd', status: 'watching', addedAt: 500 }),
      makeLocalEntry({ slug: 'missing', status: 'watching', addedAt: 400 }),
    ]
    library.progress = new Map([
      ['a', makeProgress({ slug: 'a', episode: 3, seconds: 360, duration: 1440, updatedAt: 1000 })],
      [
        'b',
        makeProgress({ slug: 'b', episode: 2, seconds: 1440, duration: 1440, updatedAt: 2000 }),
      ],
      ['c', makeProgress({ slug: 'c', episode: 1, seconds: 100, duration: 1440, updatedAt: 3000 })],
    ])
    renderHome()

    const section = screen.getByRole('region', { name: '正在追' })
    expect(within(section).getByRole('link', { name: '我的追番' })).toHaveAttribute(
      'href',
      '/library',
    )
    const cards = within(section)
      .getAllByRole('link')
      .filter((link) => link.className.includes('bh-follow-card'))
    expect(cards).toHaveLength(3)
    expect(cards[0]).toHaveAttribute('href', '/watch/b/2')
    expect(cards[0]).toHaveTextContent('B 番')
    expect(cards[0]).toHaveTextContent('看到第 2 话 100%')
    expect(cards[1]).toHaveAttribute('href', '/watch/a/3')
    expect(cards[1]).toHaveTextContent('看到第 3 话 25%')
    expect(cards[2]).toHaveAttribute('href', '/watch/d/1')
    expect(cards[2]).toHaveTextContent('尚未开看')
    expect(within(section).queryByText('C 番')).not.toBeInTheDocument()
  })

  it('shows loading and empty states without demo data or demo categories', () => {
    catalog.items = []
    catalog.isLoading = true
    const loadingView = renderHome()
    expect(screen.getByRole('heading', { level: 1, name: '正在加载番剧目录…' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '浏览番剧索引' })).not.toBeInTheDocument()
    expect(screen.getByText('还没有正在追的番剧')).toBeInTheDocument()
    loadingView.unmount()

    catalog.isLoading = false
    renderHome()
    expect(
      screen.getByRole('heading', { level: 1, name: '发现你的下一部番剧' }),
    ).toBeInTheDocument()
    expect(screen.getByText('番剧目录暂无内容，导入番剧后就会出现在这里。')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '浏览番剧索引' })).toHaveAttribute('href', '/index')
    expect(screen.getByRole('link', { name: '前往入库管理' })).toHaveAttribute('href', '/manage')
    expect(screen.queryAllByRole('button', { name: /^切换至 / })).toHaveLength(0)

    const genreCard = cardFor('类型风格')
    expect(within(genreCard).getByRole('link', { name: '奇幻' })).toHaveAttribute(
      'href',
      `/index?q=${encodeURIComponent('奇幻')}`,
    )
    const yearCard = cardFor('首播时间')
    expect(
      within(yearCard).getByRole('link', { name: String(new Date().getFullYear()) }),
    ).toHaveAttribute('href', `/index?year=${new Date().getFullYear()}`)
    expect(screen.getByRole('link', { name: '去番剧索引' })).toHaveAttribute('href', '/index')
  })

  it('shows the catalog-unavailable state and retries instead of using demo data', () => {
    catalog.items = []
    catalog.source = 'unavailable'
    renderHome()

    expect(screen.getByRole('status')).toHaveTextContent(
      '目录 API 暂不可达，页面不会用演示数据代替。请确认后端已启动。',
    )
    expect(
      screen.getByRole('heading', { level: 1, name: '番剧目录暂时不可用' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('番剧目录暂无内容，导入番剧后就会出现在这里。'),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '浏览番剧索引' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(catalog.refresh).toHaveBeenCalledTimes(1)
  })

  it('suppresses banner autoplay when reduced motion is preferred', () => {
    vi.useFakeTimers()
    const matchMediaSpy = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    catalog.items = [
      makeAnime({ slug: 'b', title: 'B 番', rating: 9.5, rank: 1 }),
      makeAnime({ slug: 'c', title: 'C 番', rating: 9.0, rank: 2 }),
    ]
    renderHome()

    act(() => {
      vi.advanceTimersByTime(15000)
    })
    expect(screen.getByRole('heading', { level: 1, name: 'B 番' })).toBeInTheDocument()
    expect(matchMediaSpy).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
  })

  it('switches between dark and light themes and persists the choice', () => {
    const { container } = renderHome()
    const root = () => container.querySelector<HTMLElement>('.bh-home')
    expect(root()).toHaveAttribute('data-theme', 'dark')

    fireEvent.click(screen.getByRole('button', { name: '切换浅色主题' }))
    expect(root()).toHaveAttribute('data-theme', 'light')
    expect(window.localStorage.getItem('easybangumi.home.theme')).toBe('light')

    fireEvent.click(screen.getByRole('button', { name: '切换深色主题' }))
    expect(root()).toHaveAttribute('data-theme', 'dark')
    expect(window.localStorage.getItem('easybangumi.home.theme')).toBe('dark')
  })

  it('restores the persisted theme and survives unavailable storage', () => {
    window.localStorage.setItem('easybangumi.home.theme', 'light')
    const persisted = renderHome()
    expect(persisted.container.querySelector('.bh-home')).toHaveAttribute('data-theme', 'light')
    persisted.unmount()

    const storageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('blocked')
        },
        setItem: () => {
          throw new Error('blocked')
        },
      },
    })
    try {
      const blocked = renderHome()
      expect(blocked.container.querySelector('.bh-home')).toHaveAttribute('data-theme', 'dark')
      fireEvent.click(screen.getByRole('button', { name: '切换浅色主题' }))
      expect(blocked.container.querySelector('.bh-home')).toHaveAttribute('data-theme', 'light')
    } finally {
      if (storageDescriptor) {
        Object.defineProperty(window, 'localStorage', storageDescriptor)
      } else {
        Reflect.deleteProperty(window, 'localStorage')
      }
    }
  })

  it('shows the account menu for signed-in users and logs out with feedback', async () => {
    auth.user = { id: 'u1', username: 'admin', name: 'Admin', role: 'ADMIN' }
    auth.status = 'authenticated'
    renderHome()

    expect(screen.getByRole('link', { name: '管理' })).toHaveAttribute('href', '/manage')
    fireEvent.click(screen.getByRole('button', { name: '账号菜单：Admin' }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('@admin · 管理员')).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: /我的追番/ })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: /入库管理/ })).not.toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: /退出登录/ })).toBeInTheDocument()

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '账号菜单：Admin' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '账号菜单：Admin' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /退出登录/ }))
    expect(auth.logout).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(toast.toast).toHaveBeenCalledWith('已退出登录'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('handles logout failures and member accounts without the admin call-to-action', async () => {
    auth.user = { id: 'u2', username: 'member', name: 'Member', role: 'MEMBER' }
    auth.status = 'authenticated'
    auth.logout.mockRejectedValueOnce(new Error('network'))
    renderHome()

    expect(screen.queryByRole('link', { name: '管理' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '账号菜单：Member' }))
    expect(screen.getByText('@member · 成员')).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /我的追番/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /入库管理/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: /退出登录/ }))
    await waitFor(() =>
      expect(toast.toast).toHaveBeenCalledWith('退出请求失败，本地会话已清除', 'info'),
    )
  })

  it('renders the floating rail and footer shortcuts', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    renderHome()

    const rail = screen.getByRole('complementary', { name: '快捷入口' })
    expect(within(rail).getByRole('link', { name: '番剧' })).toHaveAttribute('href', '/index')
    expect(within(rail).getByRole('link', { name: '追番' })).toHaveAttribute('href', '/library')
    expect(within(rail).getByRole('link', { name: '放映室' })).toHaveAttribute('href', '/rooms')
    expect(within(rail).getByRole('link', { name: '入库' })).toHaveAttribute('href', '/manage')
    fireEvent.click(within(rail).getByRole('button', { name: '回到顶部' }))
    expect(scrollSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })

    const footer = screen.getByRole('contentinfo')
    expect(within(footer).getByRole('link', { name: '番剧索引' })).toHaveAttribute('href', '/index')
    expect(within(footer).getByRole('link', { name: '放映室' })).toHaveAttribute('href', '/rooms')
  })
})
