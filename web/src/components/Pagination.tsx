import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cx } from '../lib/format'
import { paginationItems } from '../lib/pagination'

export interface PaginationProps {
  page: number
  totalPages: number
  ariaLabel: string
  info?: string
  className?: string
  disabled?: boolean
  onPageChange: (page: number) => void
}

export function Pagination({
  page,
  totalPages,
  ariaLabel,
  info,
  className,
  disabled = false,
  onPageChange,
}: PaginationProps) {
  if (totalPages <= 1) return null
  const goTo = (nextPage: number) => {
    if (disabled) return
    onPageChange(nextPage)
  }
  return (
    <nav className={cx('index-pagination', className)} aria-label={ariaLabel}>
      <button
        type="button"
        className="index-page-btn index-page-btn--nav"
        onClick={() => goTo(page - 1)}
        disabled={disabled || page <= 1}
      >
        <ChevronLeft size={14} aria-hidden="true" /> 上一页
      </button>
      {paginationItems(page, totalPages).map((item) =>
        typeof item === 'number' ? (
          <button
            key={item}
            type="button"
            className={cx('index-page-btn', item === page && 'is-active')}
            aria-current={item === page ? 'page' : undefined}
            onClick={() => goTo(item)}
            disabled={disabled}
          >
            {item}
          </button>
        ) : (
          <span key={item} className="index-page-gap" aria-hidden="true">
            …
          </span>
        ),
      )}
      <button
        type="button"
        className="index-page-btn index-page-btn--nav"
        onClick={() => goTo(page + 1)}
        disabled={disabled || page >= totalPages}
      >
        下一页 <ChevronRight size={14} aria-hidden="true" />
      </button>
      {info && <span className="index-pagination__info">{info}</span>}
    </nav>
  )
}
