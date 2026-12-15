import { describe, expect, it } from 'vitest'
import { roomUserColor } from './room-colors'

describe('roomUserColor', () => {
  it('maps names to stable palette colors', () => {
    expect(roomUserColor('')).toBe('#ff7aa8')
    expect(roomUserColor('alice')).toBe('#ff7aa8')
    expect(roomUserColor('bob')).toBe('#8ec5ff')
  })
})
