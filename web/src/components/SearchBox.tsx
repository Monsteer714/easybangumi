import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { cx } from '../lib/format'

export type SearchBoxVariant = 'default' | 'bili'

export function SearchBox({ variant = 'default' }: { variant?: SearchBoxVariant } = {}) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const isBili = variant === 'bili'

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
      } else if (event.key === '/' && !typing) {
        event.preventDefault()
        inputRef.current?.focus()
      } else if (event.key === 'Escape') {
        inputRef.current?.blur()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const keyword = query.trim()
    if (!keyword) return
    navigate(`/index?q=${encodeURIComponent(keyword)}`)
    setQuery('')
    inputRef.current?.blur()
  }

  return (
    <div className={cx('search', isBili && 'search--bili')}>
      <form className="search__box" role="search" onSubmit={submit}>
        <button type="submit" className="search__submit" aria-label="搜索">
          <Search size={15} />
        </button>
        <input
          ref={inputRef}
          className="search__input"
          value={query}
          placeholder="搜索番剧、制作公司…"
          aria-label="搜索番剧"
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="search__kbd" aria-hidden="true">
          ⌘ K
        </span>
      </form>
    </div>
  )
}
