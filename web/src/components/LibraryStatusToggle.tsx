import { useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { cx } from '../lib/format'

export type LibraryToggleStatus = 'free' | 'watching' | 'done'

const OPTIONS: ReadonlyArray<{ value: LibraryToggleStatus; label: string }> = [
  { value: 'free', label: '未追番' },
  { value: 'watching', label: '已追番' },
  { value: 'done', label: '已看完' },
]

type ToggleStyle = CSSProperties & { '--status-index': number }

interface LibraryStatusToggleProps {
  value: LibraryToggleStatus
  animeTitle: string
  onSelect: (next: LibraryToggleStatus) => void
  className?: string
}

export function LibraryStatusToggle({
  value,
  animeTitle,
  onSelect,
  className,
}: LibraryStatusToggleProps) {
  const rawActiveIndex = OPTIONS.findIndex((option) => option.value === value)
  const activeIndex = rawActiveIndex < 0 ? 0 : rawActiveIndex
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const style: ToggleStyle = { '--status-index': activeIndex }

  const selectIndex = (index: number) => {
    const option = OPTIONS[index]
    if (!option) return
    optionRefs.current[index]?.focus()
    onSelect(option.value)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === ' ' || event.key === 'Enter') {
      // Keep native radio activation while preventing the watch page's
      // document-level player shortcuts from toggling playback.
      event.stopPropagation()
      return
    }
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (activeIndex + 1) % OPTIONS.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (activeIndex - 1 + OPTIONS.length) % OPTIONS.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = OPTIONS.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    event.stopPropagation()
    selectIndex(nextIndex)
  }

  return (
    <div
      className={cx('library-status-toggle', className)}
      role="radiogroup"
      aria-label={`${animeTitle}追番状态`}
      data-status={value}
      style={style}
      onKeyDown={handleKeyDown}
    >
      <span className="library-status-toggle__thumb" aria-hidden="true" />
      {OPTIONS.map((option, index) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            ref={(node) => {
              optionRefs.current[index] = node
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            className="library-status-toggle__option"
            onClick={() => onSelect(option.value)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
