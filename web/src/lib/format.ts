const PAD = (n: number) => String(n).padStart(2, '0')

export function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00'
  const s = Math.floor(totalSeconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0 ? `${h}:${PAD(m)}:${PAD(sec)}` : `${PAD(m)}:${PAD(sec)}`
}

export function formatMinutes(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60))
  return `${m} 分钟`
}

export function formatRemaining(seconds: number, duration = 1440): string {
  const left = Math.max(0, duration - seconds)
  if (left < 60) return '不到 1 分钟'
  return `还剩 ${Math.ceil(left / 60)} 分钟`
}

export function formatDate(date: string | null | undefined, withYear = true): string {
  if (!date) return '待定'
  const [y, m, d] = date.split('-')
  if (!m || !d) return date
  return withYear ? `${y}.${m}.${d}` : `${Number(m)} 月 ${Number(d)} 日`
}

export function shortDate(date: string | null | undefined): string {
  if (!date) return '—'
  const [, m, d] = date.split('-')
  return m && d ? `${Number(m)}/${Number(d)}` : date
}

export function relativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 172_800_000) return '昨天'
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

export function episodeLabel(n: number): string {
  return `第 ${n} 话`
}

export function episodeCode(n: number): string {
  return `EP.${PAD(n)}`
}

export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export function weekdayLabel(day: number | null | undefined): string {
  if (!day || day < 1 || day > 7) return '不定期'
  return `周${WEEKDAYS[day - 1]}`
}

export function todayWeekday(): number {
  const jsDay = new Date().getDay()
  return jsDay === 0 ? 7 : jsDay
}

export function seasonLabel(season: string, year: number | null): string {
  if (!season || !year) return '待定'
  return `${year} 年${season}季`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function ratingLabel(rating: number): string {
  return Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : '—'
}

export function percent(value: number, total: number): number {
  if (!total) return 0
  return clamp((value / total) * 100, 0, 100)
}

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ')
}
