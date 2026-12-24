import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DISMISS_DELAY_MS,
  KEYBOARD_CLOSE_URL,
  KEYBOARD_URL,
  REOPEN_GAP_MS,
  createSteamKeyboard,
  shouldAutoOpenKeyboard
} from '../keyboard'

describe('shouldAutoOpenKeyboard', () => {
  it('opens only under Steam Proton outside the desktop mode', () => {
    expect(
      shouldAutoOpenKeyboard({ STEAM_COMPAT_DATA_PATH: '/x', XDG_CURRENT_DESKTOP: 'gamescope' })
    ).toBe(true)
    expect(shouldAutoOpenKeyboard({ STEAM_COMPAT_DATA_PATH: '/x' })).toBe(true)
  })

  it('stays quiet on desktop mode and on a plain Windows PC', () => {
    expect(
      shouldAutoOpenKeyboard({ STEAM_COMPAT_DATA_PATH: '/x', XDG_CURRENT_DESKTOP: 'KDE' })
    ).toBe(false)
    expect(shouldAutoOpenKeyboard({})).toBe(false)
  })
})

describe('createSteamKeyboard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('requests the Steam keyboard URL and throttles automatic repeats', () => {
    const open = vi.fn(() => Promise.resolve())
    let time = 10_000
    const keyboard = createSteamKeyboard(open, () => time, 1500)
    keyboard.request()
    time += 500
    keyboard.request()
    expect(open).toHaveBeenCalledExactlyOnceWith(KEYBOARD_URL)
    time += 1500
    keyboard.request()
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('lets a manual request through even inside the throttle window', () => {
    const open = vi.fn(() => Promise.resolve())
    const keyboard = createSteamKeyboard(open, () => 10_000, 1500)
    keyboard.request()
    keyboard.request({ force: true })
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('closes only a keyboard the launcher opened, once', () => {
    const open = vi.fn(() => Promise.resolve())
    const keyboard = createSteamKeyboard(open, () => 10_000, 1500)
    keyboard.dismiss()
    vi.runAllTimers()
    expect(open).not.toHaveBeenCalled()
    keyboard.request()
    keyboard.dismiss()
    keyboard.dismiss()
    vi.runAllTimers()
    keyboard.dismiss()
    vi.runAllTimers()
    expect(open.mock.calls).toEqual([[KEYBOARD_URL], [KEYBOARD_CLOSE_URL]])
  })

  it('stays open when the next field is focused right after Enter', () => {
    const open = vi.fn(() => Promise.resolve())
    let time = 10_000
    const keyboard = createSteamKeyboard(open, () => time, 1500)
    keyboard.request()
    // 간격 제한에 걸리는 빠른 이동과 걸리지 않는 느린 이동 모두 닫지 않아야 한다.
    for (const typing of [500, 5000]) {
      time += typing
      keyboard.dismiss()
      vi.advanceTimersByTime(DISMISS_DELAY_MS - 1)
      keyboard.request()
      vi.runAllTimers()
    }
    expect(open.mock.calls).toEqual([[KEYBOARD_URL], [KEYBOARD_URL]])
  })

  it('leaves a short gap before opening again for a field that appears right after closing', () => {
    const open = vi.fn(() => Promise.resolve())
    const keyboard = createSteamKeyboard(open)
    keyboard.request()
    keyboard.dismiss()
    vi.advanceTimersByTime(DISMISS_DELAY_MS + 30)
    keyboard.request()
    // 미뤄 둔 열기는 바로 이어진 닫기에 취소되거나 순서가 바뀌지 않는다.
    keyboard.dismiss()
    vi.advanceTimersByTime(REOPEN_GAP_MS - 31)
    expect(open.mock.calls).toEqual([[KEYBOARD_URL], [KEYBOARD_CLOSE_URL]])
    vi.advanceTimersByTime(1)
    expect(open.mock.calls).toEqual([[KEYBOARD_URL], [KEYBOARD_CLOSE_URL], [KEYBOARD_URL]])
    vi.runAllTimers()
    expect(open).toHaveBeenCalledTimes(4)
    expect(open).toHaveBeenLastCalledWith(KEYBOARD_CLOSE_URL)

    vi.advanceTimersByTime(REOPEN_GAP_MS)
    keyboard.request()
    expect(open).toHaveBeenCalledTimes(5)
  })

  it('does not wait longer than the gap when the clock is set back', () => {
    const open = vi.fn(() => Promise.resolve())
    let time = 100_000
    const keyboard = createSteamKeyboard(open, () => time)
    keyboard.request()
    keyboard.dismiss()
    vi.runAllTimers()
    time -= 60_000
    keyboard.request()
    vi.advanceTimersByTime(REOPEN_GAP_MS)
    expect(open.mock.calls).toEqual([[KEYBOARD_URL], [KEYBOARD_CLOSE_URL], [KEYBOARD_URL]])
  })

  it('can call off a pending close without opening anything', () => {
    const open = vi.fn(() => Promise.resolve())
    const keyboard = createSteamKeyboard(open)
    keyboard.keep()
    keyboard.request()
    keyboard.dismiss()
    keyboard.keep()
    vi.runAllTimers()
    expect(open.mock.calls).toEqual([[KEYBOARD_URL]])
  })

  it('does not try to close a keyboard that failed to open', async () => {
    const open = vi.fn(() => Promise.reject(new Error('no handler')))
    const keyboard = createSteamKeyboard(open, () => 0, 1500, vi.fn())
    keyboard.request()
    await vi.advanceTimersByTimeAsync(0)
    keyboard.dismiss()
    await vi.runAllTimersAsync()
    expect(open).toHaveBeenCalledOnce()
  })

  it('swallows an open failure with a warning', async () => {
    const warn = vi.fn()
    const failure = new Error('no handler')
    const keyboard = createSteamKeyboard(
      () => Promise.reject(failure),
      () => 0,
      1500,
      warn
    )
    keyboard.request()
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenCalledWith(expect.any(String), failure)
  })
})
