import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginPage } from './LoginPage'
import { ApiError } from '../api/client'
import type { ApiUser } from '../api/types'
import type { AuthStatus } from '../context/AuthContext'

const auth = vi.hoisted(() => ({
  user: null as ApiUser | null,
  status: 'anonymous' as AuthStatus,
  login: vi.fn(),
  register: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => auth,
}))

function renderLogin(path = '/login?from=/library') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/library" element={<div>library page</div>} />
        <Route path="/" element={<div>home page</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

function submitButton() {
  const form = document.querySelector('form')
  if (!form) throw new Error('login form not found')
  return within(form as HTMLFormElement).getByRole('button', { name: /登录|创建账号/ })
}

beforeEach(() => {
  auth.user = null
  auth.status = 'anonymous'
  auth.login.mockReset()
  auth.register.mockReset()
})

describe('LoginPage', () => {
  it('switches between login and registration fields', async () => {
    renderLogin()

    expect(screen.getByText('欢迎回来')).toBeInTheDocument()
    expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '使用邀请码注册' }))

    expect(screen.getByText('加入这个小圈子')).toBeInTheDocument()
    expect(screen.getByLabelText('邀请码')).toBeInTheDocument()
    expect(screen.getByLabelText('昵称')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '登录' }))

    expect(screen.getByText('欢迎回来')).toBeInTheDocument()
    expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument()
  })

  it('validates the username and password before calling the API', async () => {
    renderLogin()

    await userEvent.click(submitButton())

    expect(screen.getByRole('alert')).toHaveTextContent(
      '用户名需为 3–32 位字母、数字、下划线或连字符',
    )
    expect(auth.login).not.toHaveBeenCalled()
  })

  it('shows the API error message when login fails', async () => {
    auth.login.mockRejectedValue(new ApiError(401, '用户名或密码错误', null))
    renderLogin()

    await userEvent.type(screen.getByLabelText('用户名'), 'admin')
    await userEvent.type(screen.getByLabelText('密码'), 'password123')
    await userEvent.click(submitButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码错误')
    expect(auth.login).toHaveBeenCalledWith(
      { username: 'admin', password: 'password123' },
      expect.anything(),
    )
  })

  it('redirects to the safe return path after a successful login', async () => {
    auth.login.mockResolvedValue(undefined)
    renderLogin()

    await userEvent.type(screen.getByLabelText('用户名'), 'admin')
    await userEvent.type(screen.getByLabelText('密码'), 'password123')
    await userEvent.click(submitButton())

    expect(await screen.findByText('library page')).toBeInTheDocument()
  })

  it('redirects an authenticated visitor and rejects an unsafe return path', () => {
    auth.user = { id: 'u1', username: 'admin', name: 'Admin', role: 'ADMIN' }
    renderLogin('/login?from=//evil.example')

    expect(screen.getByText('home page')).toBeInTheDocument()
  })
})
