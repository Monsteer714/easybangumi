import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays, CheckCircle2, Compass, Heart, Play, Sparkles } from 'lucide-react'
import { AnimeCard } from '../components/AnimeCard'
import { Footer } from '../components/Footer'
import { useCatalog } from '../context/CatalogContext'
import { useLibrary } from '../context/LibraryContext'
import type { LibraryEntry, LibraryStatus } from '../types'
import { cx, episodeLabel, todayWeekday, WEEKDAYS, weekdayLabel } from '../lib/format'

const TABS: Array<{ key: LibraryStatus; label: string }> = [
  { key: 'watching', label: '追番中' },
  { key: 'wish', label: '想看' },
  { key: 'done', label: '已看完' },
]

interface LibraryHistory {
  entries: LibraryEntry[]
  source: 'local' | 'server'
  lingering: LibraryEntry[]
}

function weekDates() {
  const now = new Date()
  const jsDay = now.getDay()
  const offset = jsDay === 0 ? -6 : 1 - jsDay
  return WEEKDAYS.map((_, index) => {
    const date = new Date(now)
    date.setDate(now.getDate() + offset + index)
    return `${date.getMonth() + 1}/${date.getDate()}`
  })
}

export function LibraryPage() {
  const { entries, entriesSource, latestProgress } = useLibrary()
  const { items } = useCatalog()
  const [tab, setTab] = useState<LibraryStatus>('watching')
  const [history, setHistory] = useState<LibraryHistory>(() => ({
    entries,
    source: entriesSource,
    lingering: [],
  }))
  const [day, setDay] = useState(todayWeekday())
  const dates = weekDates()
  const weekRef = useRef<HTMLDivElement>(null)
  const activeDayRef = useRef<HTMLButtonElement>(null)
  const animeBySlug = useMemo(() => new Map(items.map((anime) => [anime.slug, anime])), [items])
  const followedSlugs = useMemo(
    () =>
      new Set(entries.filter((entry) => entry.status === 'watching').map((entry) => entry.slug)),
    [entries],
  )
  const followedShowsForDay = (weekday: number) =>
    items.filter(
      (anime) =>
        followedSlugs.has(anime.slug) && anime.weekday === weekday && anime.status === 'airing',
    )

  // Unfollowing removes the entry from the shared library immediately. Keep
  // only the removed cards in the current tab until the user switches tabs or
  // reloads. A snapshot of all entries would keep a previous session's covers
  // visible after logout, so track removed entries separately.
  let lingeringEntries = history.lingering
  if (history.entries !== entries || history.source !== entriesSource) {
    let nextLingering = history.lingering
    if (history.source !== entriesSource) {
      // A local/server switch replaces the whole library; do not treat that
      // replacement, or a logout, as a user unfollow.
      nextLingering = []
    } else {
      const current = new Set(entries.map((entry) => entry.slug))
      const removed = history.entries.filter((entry) => !current.has(entry.slug))
      if (removed.length > 0) {
        const merged = new Map(nextLingering.map((entry) => [entry.slug, entry]))
        for (const entry of removed) merged.set(entry.slug, entry)
        nextLingering = [...merged.values()]
      }
    }
    lingeringEntries = nextLingering
    setHistory({ entries, source: entriesSource, lingering: nextLingering })
  }

  const visibleEntries = useMemo(() => {
    const merged = new Map(entries.map((entry) => [entry.slug, entry]))
    for (const entry of lingeringEntries) {
      if (!merged.has(entry.slug)) merged.set(entry.slug, entry)
    }
    return [...merged.values()]
  }, [entries, lingeringEntries])

  useEffect(() => {
    const container = weekRef.current
    const active = activeDayRef.current
    if (!container || !active || container.scrollWidth <= container.clientWidth) return
    container.scrollTo({
      left: active.offsetLeft - container.clientWidth / 2 + active.clientWidth / 2,
      behavior: 'smooth',
    })
  }, [day])

  const list = visibleEntries
    .filter((entry) => entry.status === tab)
    .flatMap((entry) => {
      const anime = animeBySlug.get(entry.slug)
      return anime ? [{ anime, entry }] : []
    })
    .sort((a, b) => {
      const pa = latestProgress(a.anime.slug)?.updatedAt ?? a.entry.addedAt
      const pb = latestProgress(b.anime.slug)?.updatedAt ?? b.entry.addedAt
      return pb - pa
    })

  const todayShows = followedShowsForDay(day)

  const selectTab = (next: LibraryStatus) => {
    if (next === tab) return
    setTab(next)
    setHistory((prev) => ({ ...prev, lingering: [] }))
  }

  return (
    <div className="page library-page">
      <header className="simple-head">
        <h1>我的追番</h1>
        <Link to="/index" className="btn btn--ghost btn--sm">
          <Compass size={14} /> 发现番剧
        </Link>
      </header>

      <section className="library-calendar">
        <div className="library-calendar__head">
          <div>
            <h2 className="section-head__title">追番日历</h2>
          </div>
          <Link to="/index?status=airing" className="section-link">
            全部本季新番 →
          </Link>
        </div>

        <div className="week-strip" ref={weekRef}>
          {WEEKDAYS.map((label, index) => {
            const weekday = index + 1
            const shows = followedShowsForDay(weekday)
            const active = weekday === day
            return (
              <button
                key={label}
                type="button"
                ref={active ? activeDayRef : null}
                className={cx(
                  'week-day',
                  active && 'is-active',
                  weekday === todayWeekday() && 'is-today',
                )}
                onClick={() => setDay(weekday)}
              >
                <span className="week-day__name">
                  {weekday === todayWeekday() ? '今天' : `周${label}`}
                </span>
                <span className="week-day__date">{dates[index]}</span>
                <span className="week-day__count">
                  {shows.length > 0 ? `${shows.length} 部` : '休息'}
                </span>
                <span className="week-day__dots">
                  {shows.slice(0, 4).map((anime) => (
                    <i key={anime.slug} className="is-followed" />
                  ))}
                </span>
              </button>
            )
          })}
        </div>

        <div className="calendar-detail">
          <div className="calendar-detail__title">
            <CalendarDays size={15} />
            <span>
              {weekdayLabel(day)}的更新
              <small>{todayShows.length ? `${todayShows.length} 部作品` : '今天没有番更新'}</small>
            </span>
          </div>
          <div className="calendar-detail__list">
            {todayShows.length > 0 ? (
              todayShows.map((anime) => {
                const progress = latestProgress(anime.slug)
                return (
                  <Link
                    key={anime.slug}
                    to={`/watch/${anime.slug}/${progress?.episode ?? 1}`}
                    className="calendar-item"
                  >
                    <img src={anime.cover} alt="" />
                    <span className="calendar-item__body">
                      <strong>{anime.title}</strong>
                      <small>
                        {anime.status === 'airing'
                          ? `更新至 ${episodeLabel(anime.airedEpisodes)}`
                          : `全 ${anime.totalEpisodes} 话`}
                      </small>
                    </span>
                    {progress && (
                      <span className="calendar-item__progress">
                        <Play size={10} fill="currentColor" /> 看到 {episodeLabel(progress.episode)}
                      </span>
                    )}
                  </Link>
                )
              })
            ) : (
              <div className="calendar-empty">
                <Sparkles size={16} />
                <span>今天没有更新</span>
                <Link to="/index" className="btn btn--ghost btn--sm">
                  浏览番剧索引
                </Link>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="library-list">
        <div className="library-list__head">
          <div className="library-tabs">
            {TABS.map((item) => {
              const count = visibleEntries.filter((entry) => entry.status === item.key).length
              return (
                <button
                  key={item.key}
                  type="button"
                  className={cx('library-tab', tab === item.key && 'is-active')}
                  onClick={() => selectTab(item.key)}
                >
                  {item.label}
                  <span>{count}</span>
                </button>
              )
            })}
          </div>
        </div>

        {list.length > 0 ? (
          <div className="anime-grid anime-grid--library">
            {list.map(({ anime }) => (
              <AnimeCard key={anime.slug} anime={anime} />
            ))}
          </div>
        ) : (
          <div className="empty-state">
            {tab === 'watching' ? (
              <Play size={24} />
            ) : tab === 'done' ? (
              <CheckCircle2 size={24} />
            ) : (
              <Heart size={24} />
            )}
            <h3>
              {tab === 'watching'
                ? '还没有在追的番'
                : tab === 'done'
                  ? '还没有看完的番'
                  : '想看清单空空的'}
            </h3>
            <p>去番剧索引挑一部，从第一话开始。</p>
            <Link to="/index" className="btn btn--primary btn--sm">
              逛番剧索引
            </Link>
          </div>
        )}
      </section>

      <Footer />
    </div>
  )
}
