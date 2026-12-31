export function paginationItems(current: number, total: number): Array<number | 'gap' | 'gap-end'> {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)
  const pages = new Set<number>([1, total, current - 1, current, current + 1])
  if (current <= 3) [2, 3, 4].forEach((page) => pages.add(page))
  if (current >= total - 2) [total - 3, total - 2, total - 1].forEach((page) => pages.add(page))

  const sorted = [...pages].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b)
  const items: Array<number | 'gap' | 'gap-end'> = []
  sorted.forEach((page, index) => {
    const previous = sorted[index - 1]
    if (previous !== undefined && page - previous > 1) {
      if (page - previous === 2) {
        items.push(previous + 1)
      } else {
        items.push(previous === 1 ? 'gap' : 'gap-end')
      }
    }
    items.push(page)
  })
  return items
}
