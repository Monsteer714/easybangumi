import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LibraryStatusToggle } from './LibraryStatusToggle'

afterEach(cleanup)

describe('LibraryStatusToggle', () => {
  it('selects options with arrow/Home/End keys without bubbling to page shortcuts', () => {
    const onSelect = vi.fn()
    render(<LibraryStatusToggle value="free" animeTitle="测试番剧" onSelect={onSelect} />)
    const documentKeyDown = vi.fn()
    document.addEventListener('keydown', documentKeyDown)
    try {
      const group = screen.getByRole('radiogroup', { name: '测试番剧追番状态' })
      const free = within(group).getByRole('radio', { name: '未追番' })
      free.focus()

      fireEvent.keyDown(free, { key: 'ArrowRight', code: 'ArrowRight' })
      expect(onSelect).toHaveBeenLastCalledWith('watching')
      expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '已追番' }))

      fireEvent.keyDown(within(group).getByRole('radio', { name: '已追番' }), {
        key: 'ArrowLeft',
        code: 'ArrowLeft',
      })
      expect(onSelect).toHaveBeenLastCalledWith('done')
      expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '已看完' }))

      fireEvent.keyDown(within(group).getByRole('radio', { name: '已看完' }), {
        key: 'Home',
        code: 'Home',
      })
      expect(document.activeElement).toBe(free)
      fireEvent.keyDown(free, { key: 'End', code: 'End' })
      expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '已看完' }))

      expect(documentKeyDown).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', documentKeyDown)
    }
  })

  it('stops Space/Enter keydown from reaching page shortcuts', () => {
    const onSelect = vi.fn()
    render(<LibraryStatusToggle value="free" animeTitle="测试番剧" onSelect={onSelect} />)
    const documentKeyDown = vi.fn()
    document.addEventListener('keydown', documentKeyDown)
    try {
      const free = screen.getByRole('radio', { name: '未追番' })
      fireEvent.keyDown(free, { key: ' ', code: 'Space' })
      fireEvent.keyDown(free, { key: 'Enter', code: 'Enter' })
      expect(documentKeyDown).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', documentKeyDown)
    }
  })
})
