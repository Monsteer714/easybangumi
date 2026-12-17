import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { LogIn, UserPlus } from 'lucide-react'
import { ApiError } from '../api/client'
import { LogoMark } from '../components/Logo'
import { useAuth } from '../context/AuthContext'
import { DEMO_MODE } from '../lib/runtime'

type Mode = 'login' | 'register'

function safeRedirect(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/'
  if (value === '/login' || value.startsWith('/login?')) return '/'
  // eslint-disable-next-line no-control-regex -- intentionally reject ASCII control characters in redirect targets
  if (/[\\\u0000-\u001f]/.test(value)) return '/'
  return value
}

export function LoginPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { user, status, login, register, config } = useAuth()
  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const mounted = useRef(true)
  const requestRef = useRef<AbortController | null>(null)
  const redirect = safeRedirect(params.get('from'))
  const registrationEnabled = config.registrationEnabled
  const activeMode: Mode = registrationEnabled ? mode : 'login'
  const localAdminLogin =
    config.mode === 'local' && username.trim().toLowerCase() === 'admin' && password === 'admin'

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      requestRef.current?.abort()
    }
  }, [])

  if (user) return <Navigate to={redirect} replace />

  const validate = (): string | null => {
    if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username.trim())) {
      return '用户名需为 3–32 位字母、数字、下划线或连字符'
    }
    if (!localAdminLogin && (password.length < 8 || password.length > 128)) {
      return '密码需为 8–128 位'
    }
    if (activeMode === 'register') {
      if (name.trim().length < 1 || name.trim().length > 40) {
        return '昵称需为 1–40 个字符'
      }
      if (code.trim().length < 6 || code.trim().length > 64) {
        return '邀请码需为 6–64 个字符'
      }
    }
    return null
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    setSubmitting(true)
    setError(null)
    const controller = new AbortController()
    requestRef.current = controller
    const timer = window.setTimeout(() => controller.abort(), 10_000)
    try {
      if (activeMode === 'login') {
        await login({ username: username.trim(), password }, controller.signal)
      } else {
        await register(
          {
            code: code.trim(),
            username: username.trim(),
            password,
            name: name.trim(),
          },
          controller.signal,
        )
      }
      if (!mounted.current) return
      navigate(redirect, { replace: true })
    } catch (reason) {
      if (!mounted.current) return
      setError(
        reason instanceof ApiError
          ? reason.message
          : reason instanceof DOMException && reason.name === 'AbortError'
            ? '请求超时，请重试'
            : '无法连接 API，请确认后端已启动',
      )
    } finally {
      window.clearTimeout(timer)
      if (requestRef.current === controller) requestRef.current = null
      if (mounted.current) setSubmitting(false)
    }
  }

  const switchMode = (next: Mode) => {
    setMode(next)
    setError(null)
  }

  return (
    <div className="auth-page">
      <div className="auth-card panel">
        <div className="auth-brand">
          <span className="auth-brand__mark">
            <LogoMark />
          </span>
          <span>
            <strong>EasyBangumi</strong>
            <small>私人追番站</small>
          </span>
        </div>

        <h1 className="auth-title">{activeMode === 'login' ? '欢迎回来' : '加入这个小圈子'}</h1>
        <p className="auth-sub">
          {activeMode === 'login'
            ? '登录后同步追番状态；播放进度本地优先并写回 API，完整逐集历史仍在接入中。'
            : '注册需要管理员签发的邀请码，邀请码只能使用一次。'}
        </p>

        {registrationEnabled && (
          <div className="auth-tabs" role="group" aria-label="登录或注册">
            <button
              type="button"
              className={activeMode === 'login' ? 'is-active' : undefined}
              aria-pressed={activeMode === 'login'}
              onClick={() => switchMode('login')}
            >
              登录
            </button>
            <button
              type="button"
              className={activeMode === 'register' ? 'is-active' : undefined}
              aria-pressed={activeMode === 'register'}
              onClick={() => switchMode('register')}
            >
              使用邀请码注册
            </button>
          </div>
        )}

        <form className="auth-form" onSubmit={submit} noValidate>
          {activeMode === 'register' && (
            <>
              <label className="auth-field">
                <span>邀请码</span>
                <input
                  className="input"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="one-time-code"
                  placeholder="管理员提供的一次性邀请码"
                  required
                />
              </label>
              <label className="auth-field">
                <span>昵称</span>
                <input
                  className="input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="nickname"
                  placeholder="显示在个人资料和放映室里"
                  required
                />
              </label>
            </>
          )}

          <label className="auth-field">
            <span>用户名</span>
            <input
              className="input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="3–32 位字母、数字、_ 或 -"
              required
            />
          </label>

          <label className="auth-field">
            <span>密码</span>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={activeMode === 'login' ? 'current-password' : 'new-password'}
              placeholder={config.mode === 'local' ? '本地模式默认 admin' : '至少 8 位'}
              required
            />
          </label>

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          {status === 'unavailable' && !error && (
            <p className="auth-note auth-note--warn" role="status">
              {DEMO_MODE
                ? 'API 暂不可达；当前只能以演示模式浏览。'
                : 'API 暂不可达，请确认后端已启动后再登录。'}
            </p>
          )}

          <button
            type="submit"
            className="btn btn--primary auth-submit"
            disabled={submitting || status === 'loading'}
          >
            {submitting ? (
              '请稍候…'
            ) : activeMode === 'login' ? (
              <>
                <LogIn size={15} /> 登录
              </>
            ) : (
              <>
                <UserPlus size={15} /> 创建账号
              </>
            )}
          </button>
        </form>

        <p className="auth-note">
          不登录也可以浏览番剧索引；播放与追番同步需要登录。 完整逐集历史仍在接入中。
        </p>
        <Link to="/" className="auth-back">
          {DEMO_MODE ? '先以演示模式看看' : '返回首页'}
        </Link>
      </div>
    </div>
  )
}
