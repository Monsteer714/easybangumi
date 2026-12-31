import { useCallback, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { AlertTriangle, Link2, RefreshCw, Unlink } from 'lucide-react'
import { getBangumiStatus, retryBangumi, startBangumi, unbindBangumi } from '../api/bangumi'
import type { ApiBangumiStatus } from '../api/types'
import { useToast } from '../context/ToastContext'
import { isAllowedBangumiAuthorizeUrl } from '../lib/bangumi'

type BusyAction = 'start' | 'unbind' | 'retry' | null

interface BangumiAccountSectionProps {
  navigateTo?: (url: string) => void
}

function formatLastSync(value: string | null): string {
  if (!value) return '未同步'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

export function BangumiAccountSection({
  navigateTo = (url) => window.location.assign(url),
}: BangumiAccountSectionProps) {
  const location = useLocation()
  const { toast } = useToast()
  const [status, setStatus] = useState<ApiBangumiStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState<BusyAction>(null)
  const [confirmingUnbind, setConfirmingUnbind] = useState(false)

  const fetchStatus = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await getBangumiStatus(signal)
      if (!signal?.aborted) {
        setStatus(next)
        setError(false)
      }
    } catch {
      if (!signal?.aborted) setError(true)
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  const reloadStatus = useCallback(async () => {
    setLoading(true)
    setError(false)
    await fetchStatus()
  }, [fetchStatus])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    queueMicrotask(() => {
      if (active) void fetchStatus(controller.signal)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [fetchStatus])

  const handleStart = async () => {
    setBusy('start')
    try {
      const returnTo = `${location.pathname}${location.search}${location.hash}`
      const result = await startBangumi({ returnTo })
      if (!isAllowedBangumiAuthorizeUrl(result.authorizeUrl)) {
        toast('Bangumi 授权链接无效，请稍后重试', 'info')
        return
      }
      navigateTo(result.authorizeUrl)
    } catch {
      toast('发起 Bangumi 授权失败，请重试', 'info')
    } finally {
      setBusy(null)
    }
  }

  const handleUnbind = async () => {
    setBusy('unbind')
    try {
      await unbindBangumi()
      toast('Bangumi 账号已解绑')
      setConfirmingUnbind(false)
      await reloadStatus()
    } catch {
      toast('解绑 Bangumi 账号失败，请重试', 'info')
    } finally {
      setBusy(null)
    }
  }

  const handleRetry = async () => {
    setBusy('retry')
    try {
      const result = await retryBangumi()
      toast(`已重新加入同步队列：${result.requeued} 个事件`)
      await reloadStatus()
    } catch {
      toast('重试同步失败，请稍后重试', 'info')
    } finally {
      setBusy(null)
    }
  }

  if (loading && !status) {
    return (
      <div className="bh-account-bangumi bh-account-bangumi--muted" role="status">
        正在加载 Bangumi 绑定状态…
      </div>
    )
  }

  if (error && !status) {
    return (
      <div className="bh-account-bangumi">
        <p className="bh-account-bangumi__error" role="alert">
          无法获取 Bangumi 绑定状态
        </p>
        <button type="button" className="bh-account-menu__item" onClick={() => void reloadStatus()}>
          <RefreshCw size={14} /> 重试
        </button>
      </div>
    )
  }

  if (!status?.enabled) return null

  if (!status.linked) {
    return (
      <section className="bh-account-bangumi" aria-label="Bangumi 账号">
        <button
          type="button"
          className="bh-account-menu__item"
          disabled={busy !== null}
          onClick={() => void handleStart()}
        >
          <Link2 size={15} /> 绑定 Bangumi 账号
        </button>
      </section>
    )
  }

  return (
    <section className="bh-account-bangumi" aria-label="Bangumi 账号">
      <div className="bh-account-bangumi__info">
        <strong>Bangumi 账号：{status.bangumiUsername ?? '已绑定'}</strong>
        <span>上次同步：{formatLastSync(status.lastSyncAt)}</span>
        <span>
          待同步 {status.pendingCount} · 失败 {status.failedCount}
        </span>
        {status.lastError && (
          <span className="bh-account-bangumi__error">同步错误：{status.lastError}</span>
        )}
      </div>

      {status.needsReauth && (
        <p className="bh-account-bangumi__warning" role="alert">
          <AlertTriangle size={14} /> 授权已失效，请重新授权
        </p>
      )}

      {status.needsReauth ? (
        <button
          type="button"
          className="bh-account-menu__item"
          disabled={busy !== null}
          onClick={() => void handleStart()}
        >
          <Link2 size={15} /> 重新授权 Bangumi 账号
        </button>
      ) : (
        <button
          type="button"
          className="bh-account-menu__item"
          disabled={busy !== null || status.failedCount === 0}
          onClick={() => void handleRetry()}
        >
          <RefreshCw size={15} /> 重试同步
        </button>
      )}

      {confirmingUnbind ? (
        <div
          className="bh-account-bangumi__confirm"
          role="group"
          aria-label="确认解绑 Bangumi 账号"
        >
          <p>解绑会删除未同步事件，且不会回滚 Bangumi 已写入的数据。</p>
          <div className="bh-account-bangumi__confirm-actions">
            <button
              type="button"
              className="bh-account-bangumi__danger"
              disabled={busy !== null}
              onClick={() => void handleUnbind()}
            >
              确认解绑
            </button>
            <button
              type="button"
              className="bh-account-bangumi__secondary"
              disabled={busy !== null}
              onClick={() => setConfirmingUnbind(false)}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="bh-account-menu__item"
          disabled={busy !== null}
          onClick={() => setConfirmingUnbind(true)}
        >
          <Unlink size={15} /> 解绑 Bangumi 账号
        </button>
      )}
    </section>
  )
}
