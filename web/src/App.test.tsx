import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScrollToTop } from './App'

function LinkButton() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate('/watch/frieren/2')}>
      go
    </button>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ScrollToTop', () => {
  it('resets scroll instantly on initial load and route changes', async () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    render(
      <MemoryRouter initialEntries={['/index']}>
        <ScrollToTop />
        <Routes>
          <Route path="/index" element={<LinkButton />} />
          <Route path="/watch/:slug/:ep" element={<div>watch page</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(scrollSpy).toHaveBeenLastCalledWith({ top: 0, left: 0, behavior: 'instant' })

    await userEvent.click(screen.getByRole('button', { name: 'go' }))

    expect(screen.getByText('watch page')).toBeInTheDocument()
    expect(scrollSpy).toHaveBeenCalledTimes(2)
    expect(scrollSpy).toHaveBeenLastCalledWith({ top: 0, left: 0, behavior: 'instant' })
  })
})
