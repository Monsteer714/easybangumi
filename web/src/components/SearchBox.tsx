import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, Sparkles } from 'lucide-react'
import { useCatalog } from '../context/CatalogContext'
import { cx, ratingLabel } from '../lib/format'

export type SearchBoxVariant = 'default' | 'bili'

const INSPIRATION_WORDS = ['芙莉莲', '药屋少女', '孤独摇滚', '治愈', '赛博朋克']

export function SearchBox({ variant = 'default' }: { variant?: SearchBoxVariant } = {}) {
  const navigate = useNavigate()
  const { items } = useCatalog()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const isBili = variant === 'bili'

  const results = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return []
    return items
      .filter((anime) =>
        [anime.title, anime.titleJa, anime.titleRomaji, anime.studio, ...anime.genres]
          .join(' ')
          .toLowerCase()
          .includes(keyword),
      )
      .slice(0, 5)
  }, [items, query])

  const suggestions = useMemo(
    () =>
      isBili
        ? items.slice(0, 5).map((anime) => ({ key: anime.slug, label: anime.title }))
        : INSPIRATION_WORDS.map((word) => ({ key: word, label: word })),
    [isBili, items],
  )

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
        setOpen(true)
      } else if (event.key === '/' && !typing) {
        event.preventDefault()
        inputRef.current?.focus()
        setOpen(true)
      } else if (event.key === 'Escape') {
        setOpen(false)
        inputRef.current?.blur()
      }
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const submit = () => {
    const keyword = query.trim()
    if (!keyword) return
    navigate(`/browse?q=${encodeURIComponent(keyword)}`)
    setOpen(false)
    inputRef.current?.blur()
  }

  return (
    <div className={cx('search', isBili && 'search--bili')} ref={wrapRef}>
      <form
        className="search__box"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Search size={15} />
        <input
          ref={inputRef}
          className="search__input"
          value={query}
          placeholder="搜索番剧、制作公司…"
          aria-label="搜索番剧"
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
        />
        <span className="search__kbd">⌘ K</span>
      </form>

      {open && (
        <div className="search__pop">
          {!query.trim() && (
            <>
              <div className="search__hint">{isBili ? '番剧速览' : '搜索灵感'}</div>
              {suggestions.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className="search__item"
                  onClick={() => {
                    setQuery(label)
                    inputRef.current?.focus()
                  }}
                >
                  <span className="search__suggest-icon">
                    <Sparkles size={14} />
                  </span>
                  <span className="search__item-title">{label}</span>
                  <span className="search__item-meta">按回车搜索</span>
                </button>
              ))}
              {isBili && suggestions.length === 0 && (
                <div className="search__empty">输入标题、制作公司或类型开始搜索</div>
              )}
            </>
          )}

          {query.trim() && results.length === 0 && (
            <div className="search__empty">没有找到「{query}」，试试别的关键词</div>
          )}

          {query.trim() &&
            results.map((anime) => (
              <button
                key={anime.slug}
                type="button"
                className="search__item"
                onClick={() => {
                  navigate(`/anime/${anime.slug}`)
                  setOpen(false)
                  setQuery('')
                }}
              >
                <img src={anime.cover} alt="" />
                <span className="search__item-body">
                  <span className="search__item-title">{anime.title}</span>
                  <span className="search__item-meta">
                    {anime.year} · {anime.studio} · {anime.genres.join(' / ')}
                  </span>
                </span>
                <span className="search__item-rating">{ratingLabel(anime.rating)}</span>
              </button>
            ))}

          {query.trim() && (
            <button type="button" className="search__all" onClick={submit}>
              在番剧库中搜索「{query.trim()}」→
            </button>
          )}
        </div>
      )}
    </div>
  )
}
