import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveBangumiCallbackNotice } from '../lib/bangumi'
import { BangumiCallbackNotice } from './BangumiCallbackNotice'

const toast = vi.hoisted(() => vi.fn())

vi.mock('../context/ToastContext', () => ({ useToast: () => ({ toast }) }))

function LocationProbe() {
  const location = useLocation()
  return (
    <div data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</div>
  )
}

function renderNotice(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BangumiCallbackNotice />
      <LocationProbe />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  toast.mockReset()
})

describe('resolveBangumiCallbackNotice', () => {
  it('maps success and fixed error codes to Chinese messages', () => {
    expect(resolveBangumiCallbackNotice('?bangumi=linked')).toEqual({
      message: 'Bangumi 账号绑定成功',
      tone: 'success',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=reauth')).toEqual({
      message: 'Bangumi 账号授权已更新',
      tone: 'success',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=state')).toEqual({
      message: 'Bangumi 授权请求已失效，请重新发起绑定',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=session')).toEqual({
      message: '登录状态已失效，请重新登录后再绑定 Bangumi 账号',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=disabled')).toEqual({
      message: 'Bangumi 账号绑定未启用',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=denied')).toEqual({
      message: '已取消 Bangumi 授权',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=provider')).toEqual({
      message: 'Bangumi 授权服务返回错误，请重试',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=conflict')).toEqual({
      message: 'Bangumi 账号冲突，请先解绑 Bangumi 账号再重试',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=exchange')).toEqual({
      message: 'Bangumi 授权交换失败，请重试',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=save')).toEqual({
      message: '保存 Bangumi 绑定失败，请重试',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?bangumi=error&bangumiError=unknown')).toEqual({
      message: 'Bangumi 授权失败，请重新发起绑定',
      tone: 'info',
    })
    expect(resolveBangumiCallbackNotice('?foo=1')).toBeNull()
  })

  it.each(['__proto__', 'constructor', 'toString'])(
    'ignores object-prototype keys as error codes: %s',
    (code) => {
      expect(resolveBangumiCallbackNotice(`?bangumi=error&bangumiError=${code}`)).toEqual({
        message: 'Bangumi 授权失败，请重新发起绑定',
        tone: 'info',
      })
    },
  )
})

describe('BangumiCallbackNotice', () => {
  it('toasts the callback result and strips only the Bangumi query parameters', async () => {
    renderNotice('/library?foo=1&bangumi=error&bangumiError=conflict#top')

    expect(toast).toHaveBeenCalledWith('Bangumi 账号冲突，请先解绑 Bangumi 账号再重试', 'info')
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/library?foo=1#top'),
    )
  })

  it('is a no-op without callback parameters', () => {
    renderNotice('/library?foo=1')
    expect(toast).not.toHaveBeenCalled()
    expect(screen.getByTestId('location')).toHaveTextContent('/library?foo=1')
  })

  it('shows success notices and removes the last remaining query parameter', async () => {
    renderNotice('/?bangumi=linked')
    expect(toast).toHaveBeenCalledWith('Bangumi 账号绑定成功', 'success')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/))
  })

  it('does not crash on prototype-key error codes', async () => {
    renderNotice('/?bangumi=error&bangumiError=__proto__')
    expect(toast).toHaveBeenCalledWith('Bangumi 授权失败，请重新发起绑定', 'info')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/))
  })
})
