import { afterEach, describe, expect, it, vi } from 'vitest'
import { newlyPressed, watchGamepads } from '../gamepad'

function buttons(...pressed: number[]): boolean[] {
  return Array.from({ length: 17 }, (_, index) => pressed.includes(index))
}

describe('newlyPressed', () => {
  it('maps A, B, Y, View and the d-pad to launcher commands', () => {
    expect(newlyPressed([], buttons(0, 1, 3, 8, 12, 13, 14, 15))).toEqual([
      'activate',
      'back',
      'home',
      'reload',
      'previous',
      'previous',
      'next',
      'next'
    ])
  })

  it('fires only on the press edge, not while a button is held', () => {
    expect(newlyPressed(buttons(1), buttons(1))).toEqual([])
    expect(newlyPressed(buttons(1), buttons())).toEqual([])
    expect(newlyPressed(buttons(), buttons(1))).toEqual(['back'])
  })

  it('ignores unmapped buttons such as X, bumpers, triggers and Start', () => {
    expect(newlyPressed([], buttons(2, 4, 5, 6, 7, 9, 10, 11, 16))).toEqual([])
  })
})

describe('watchGamepads', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('polls only while active and skips non-standard pads', () => {
    vi.useFakeTimers()
    let pads: unknown[] = []
    const getGamepads = vi.fn(() => pads)
    vi.stubGlobal('navigator', { getGamepads })
    const onCommand = vi.fn()
    const setActive = watchGamepads(onCommand)

    vi.advanceTimersByTime(200)
    expect(getGamepads).not.toHaveBeenCalled()

    setActive(true)
    pads = [
      { index: 0, mapping: 'standard', buttons: buttons(1).map((pressed) => ({ pressed })) },
      { index: 1, mapping: '', buttons: buttons(3).map((pressed) => ({ pressed })) },
      null
    ]
    vi.advanceTimersByTime(50)
    vi.advanceTimersByTime(50)
    expect(onCommand.mock.calls).toEqual([['back']])

    setActive(false)
    const polls = getGamepads.mock.calls.length
    vi.advanceTimersByTime(200)
    expect(getGamepads.mock.calls.length).toBe(polls)
  })
})
