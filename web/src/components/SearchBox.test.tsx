import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { SearchBox } from './SearchBox'

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderSearch() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <SearchBox variant="bili" />
      <LocationProbe />
    </MemoryRouter>,
  )
}

describe('SearchBox', () => {
  it('sends the keyword straight to the index without a result dropdown', async () => {
    renderSearch()

    const input = screen.getByRole('textbox', { name: '搜索番剧' })
    await userEvent.type(input, '芙莉莲')

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.queryByText('番剧速览')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '搜索' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '搜索' }))

    expect(screen.getByTestId('location')).toHaveTextContent(
      `/index?q=${encodeURIComponent('芙莉莲')}`,
    )
    expect(input).toHaveValue('')
  })

  it('submits with Enter and ignores blank keywords', async () => {
    renderSearch()

    const input = screen.getByRole('textbox', { name: '搜索番剧' })
    await userEvent.type(input, '   {enter}')
    expect(screen.getByTestId('location')).toHaveTextContent('/')

    await userEvent.type(input, 'Frieren{enter}')
    expect(screen.getByTestId('location')).toHaveTextContent('/index?q=Frieren')
  })
})
