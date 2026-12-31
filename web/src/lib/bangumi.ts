const ERROR_MESSAGES = new Map<string, string>([
  ['state', 'Bangumi 授权请求已失效，请重新发起绑定'],
  ['session', '登录状态已失效，请重新登录后再绑定 Bangumi 账号'],
  ['disabled', 'Bangumi 账号绑定未启用'],
  ['denied', '已取消 Bangumi 授权'],
  ['provider', 'Bangumi 授权服务返回错误，请重试'],
  ['conflict', 'Bangumi 账号冲突，请先解绑 Bangumi 账号再重试'],
  ['exchange', 'Bangumi 授权交换失败，请重试'],
  ['save', '保存 Bangumi 绑定失败，请重试'],
])

export function isAllowedBangumiAuthorizeUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:') return true
    if (url.protocol !== 'http:') return false
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

export interface BangumiCallbackNoticeResult {
  message: string
  tone: 'success' | 'info'
}

export function resolveBangumiCallbackNotice(search: string): BangumiCallbackNoticeResult | null {
  const params = new URLSearchParams(search)
  const result = params.get('bangumi')
  if (!result) return null
  if (result === 'linked') return { message: 'Bangumi 账号绑定成功', tone: 'success' }
  if (result === 'reauth') return { message: 'Bangumi 账号授权已更新', tone: 'success' }
  const code = params.get('bangumiError')
  const message =
    (code ? ERROR_MESSAGES.get(code) : undefined) ?? 'Bangumi 授权失败，请重新发起绑定'
  return { message, tone: 'info' }
}
