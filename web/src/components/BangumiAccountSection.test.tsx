import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiBangumiStatus } from '../api/types'
import { isAllowedBangumiAuthorizeUrl } from '../lib/bangumi'
import { BangumiAccountSection } from './BangumiAccountSection'

const api = vi.hoisted(() => ({
  getBangumiStatus: vi.fn(),
  startBangumi: vi.fn(),
  unbindBangumi: vi.fn(),
  retryBangumi: vi.fn(),
}))

const toast = vi.hoisted(() => vi.fn())

vi.mock('../api/bangumi', () => api)
vi.mock('../context/ToastContext', () => ({ useToast: () => ({ toast }) }))

function makeStatus(overrides: Partial<ApiBangumiStatus> = {}): ApiBangumiStatus {
  return {
    enabled: true,
    linked: false,
    bangumiUsername: null,
    lastSyncAt: null,
    lastError: null,
    pendingCount: 0,
    failedCount: 0,
    needsReauth: false,
    ...overrides,
  }
}

function renderSection(initialPath = '/library?tab=1#top') {
  const navigateTo = vi.fn()
  const view = render(
    <MemoryRouter initialEntries={[initialPath]}>
      <BangumiAccountSection navigateTo={navigateTo} />
    </MemoryRouter>,
  )
  return { ...view, navigateTo }
}

beforeEach(() => {
  api.getBangumiStatus.mockReset()
  api.startBangumi.mockReset()
  api.unbindBangumi.mockReset()
  api.retryBangumi.mockReset()
  toast.mockReset()
})

describe('isAllowedBangumiAuthorizeUrl', () => {
  it('allows https and localhost http URLs only', () => {
    expect(isAllowedBangumiAuthorizeUrl('https://bgm.tv/oauth/authorize')).toBe(true)
    expect(isAllowedBangumiAuthorizeUrl('http://localhost:3000/oauth')).toBe(true)
    expect(isAllowedBangumiAuthorizeUrl('http://127.0.0.1:4000/oauth')).toBe(true)
    expect(isAllowedBangumiAuthorizeUrl('http://[::1]:4000/oauth')).toBe(true)
    expect(isAllowedBangumiAuthorizeUrl('http://evil.example/oauth')).toBe(false)
    expect(isAllowedBangumiAuthorizeUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedBangumiAuthorizeUrl('not a url')).toBe(false)
  })
})

describe('BangumiAccountSection', () => {
  it('shows loading and then hides disabled OAuth status', async () => {
    let resolve!: (value: ApiBangumiStatus) => void
    api.getBangumiStatus.mockReturnValue(
      new Promise<ApiBangumiStatus>((res) => {
        resolve = res
      }),
    )
    const { container } = renderSection()

    expect(screen.getByRole('status')).toHaveTextContent('正在加载 Bangumi 绑定状态')
    resolve(makeStatus({ enabled: false }))
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(container.querySelector('[aria-label="Bangumi 账号"]')).toBeNull()
  })

  it('shows an inline error and retries status loading', async () => {
    api.getBangumiStatus
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(makeStatus({ enabled: true }))

    renderSection()

    expect(await screen.findByRole('alert')).toHaveTextContent('无法获取 Bangumi 绑定状态')
    await userEvent.click(screen.getByRole('button', { name: /重试$/ }))
    expect(await screen.findByRole('button', { name: /绑定 Bangumi 账号/ })).toBeInTheDocument()
    expect(api.getBangumiStatus).toHaveBeenCalledTimes(2)
  })

  it('starts binding with the current path/search/hash and navigates to the authorize URL', async () => {
    api.getBangumiStatus.mockResolvedValue(makeStatus())
    api.startBangumi.mockResolvedValue({
      authorizeUrl: 'https://bgm.test/oauth/authorize?state=abc',
    })
    const { navigateTo } = renderSection()

    await userEvent.click(await screen.findByRole('button', { name: /绑定 Bangumi 账号/ }))

    expect(api.startBangumi).toHaveBeenCalledWith({ returnTo: '/library?tab=1#top' })
    expect(navigateTo).toHaveBeenCalledWith('https://bgm.test/oauth/authorize?state=abc')
  })

  it('rejects an unsafe authorize URL and reports start failures', async () => {
    api.getBangumiStatus.mockResolvedValue(makeStatus())
    api.startBangumi.mockResolvedValueOnce({ authorizeUrl: 'javascript:alert(1)' })
    const { navigateTo } = renderSection()

    await userEvent.click(await screen.findByRole('button', { name: /绑定 Bangumi 账号/ }))
    expect(navigateTo).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('Bangumi 授权链接无效，请稍后重试', 'info')

    api.startBangumi.mockRejectedValueOnce(new Error('failed'))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /绑定 Bangumi 账号/ })).toBeEnabled(),
    )
    await userEvent.click(screen.getByRole('button', { name: /绑定 Bangumi 账号/ }))
    expect(toast).toHaveBeenCalledWith('发起 Bangumi 授权失败，请重试', 'info')
  })

  it('renders ACTIVE status, disables retry at zero failures, and confirms unbind', async () => {
    api.getBangumiStatus
      .mockResolvedValueOnce(
        makeStatus({
          linked: true,
          bangumiUsername: 'alice',
          pendingCount: 2,
          failedCount: 0,
          lastError: '上次失败',
        }),
      )
      .mockResolvedValueOnce(makeStatus({ linked: false }))
    api.unbindBangumi.mockResolvedValue({ ok: true })

    renderSection()

    expect(await screen.findByText('Bangumi 账号：alice')).toBeInTheDocument()
    expect(screen.getByText('上次同步：未同步')).toBeInTheDocument()
    expect(screen.getByText('待同步 2 · 失败 0')).toBeInTheDocument()
    expect(screen.getByText('同步错误：上次失败')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /重试同步/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /重新授权 Bangumi 账号/ })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /解绑 Bangumi 账号/ }))
    expect(screen.getByRole('group', { name: '确认解绑 Bangumi 账号' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('group', { name: '确认解绑 Bangumi 账号' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /解绑 Bangumi 账号/ }))
    await userEvent.click(screen.getByRole('button', { name: '确认解绑' }))
    expect(api.unbindBangumi).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('Bangumi 账号已解绑')
    expect(await screen.findByRole('button', { name: /绑定 Bangumi 账号/ })).toBeInTheDocument()
  })

  it('reports unbind failures without refreshing', async () => {
    api.getBangumiStatus.mockResolvedValue(
      makeStatus({ linked: true, bangumiUsername: 'alice', failedCount: 1 }),
    )
    api.unbindBangumi.mockRejectedValue(new Error('failed'))

    renderSection()

    await userEvent.click(await screen.findByRole('button', { name: /解绑 Bangumi 账号/ }))
    await userEvent.click(screen.getByRole('button', { name: '确认解绑' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('解绑 Bangumi 账号失败，请重试', 'info'))
    expect(api.getBangumiStatus).toHaveBeenCalledTimes(1)
  })

  it('retries failed events, toasts the count, refreshes status, and handles errors', async () => {
    api.getBangumiStatus
      .mockResolvedValueOnce(
        makeStatus({
          linked: true,
          bangumiUsername: 'alice',
          lastSyncAt: '2026-12-01T00:00:00.000Z',
          failedCount: 2,
        }),
      )
      .mockResolvedValueOnce(makeStatus({ linked: true, bangumiUsername: 'alice' }))
    api.retryBangumi.mockResolvedValueOnce({ requeued: 2 })

    renderSection()

    expect(await screen.findByText(/上次同步：/)).toHaveTextContent(/2026/)
    const retryButton = screen.getByRole('button', { name: /重试同步/ })
    expect(retryButton).toBeEnabled()
    await userEvent.click(retryButton)
    expect(api.retryBangumi).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('已重新加入同步队列：2 个事件')
    await waitFor(() => expect(api.getBangumiStatus).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('button', { name: /重试同步/ })).toBeDisabled())
  })

  it('reports retry failures without clearing the failed status', async () => {
    api.getBangumiStatus.mockResolvedValue(
      makeStatus({ linked: true, bangumiUsername: 'alice', failedCount: 1 }),
    )
    api.retryBangumi.mockRejectedValue(new Error('failed'))

    renderSection()

    await userEvent.click(await screen.findByRole('button', { name: /重试同步/ }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('重试同步失败，请稍后重试', 'info'))
    expect(api.getBangumiStatus).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: /重试同步/ })).toBeEnabled()
  })

  it('renders NEEDS_REAUTH with reauthorize and unbind, without retry', async () => {
    api.getBangumiStatus.mockResolvedValue(
      makeStatus({
        linked: true,
        bangumiUsername: 'alice',
        needsReauth: true,
        failedCount: 3,
        lastError: 'token expired',
      }),
    )
    api.startBangumi.mockResolvedValue({
      authorizeUrl: 'https://bgm.test/oauth/authorize?state=reauth',
    })

    const { navigateTo } = renderSection()

    expect(await screen.findByRole('alert')).toHaveTextContent('授权已失效，请重新授权')
    expect(screen.queryByRole('button', { name: /重试同步/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /解绑 Bangumi 账号/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /重新授权 Bangumi 账号/ }))
    expect(api.startBangumi).toHaveBeenCalledWith({ returnTo: '/library?tab=1#top' })
    expect(navigateTo).toHaveBeenCalledWith('https://bgm.test/oauth/authorize?state=reauth')
  })
})
