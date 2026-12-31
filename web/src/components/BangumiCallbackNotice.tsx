import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useToast } from '../context/ToastContext'
import { resolveBangumiCallbackNotice } from '../lib/bangumi'

export function BangumiCallbackNotice() {
  const location = useLocation()
  const navigate = useNavigate()
  const { toast } = useToast()
  const lastHandled = useRef<string | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (!params.has('bangumi')) return
    const key = `${location.pathname}${location.search}`
    if (lastHandled.current === key) return
    lastHandled.current = key

    const notice = resolveBangumiCallbackNotice(location.search)
    if (notice) toast(notice.message, notice.tone)
    params.delete('bangumi')
    params.delete('bangumiError')
    const nextSearch = params.toString()
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch.length > 0 ? `?${nextSearch}` : '',
        hash: location.hash,
      },
      { replace: true, state: location.state },
    )
  }, [location, navigate, toast])

  return null
}
