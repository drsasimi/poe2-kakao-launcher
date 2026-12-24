import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRepainter } from '../repaint'

describe('createRepainter', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('paints a few more times after one change and then stays idle', () => {
    const paint = vi.fn()
    createRepainter(paint, [100, 300]).request()
    expect(paint).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(paint).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(200)
    expect(paint).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    expect(paint).toHaveBeenCalledTimes(2)
  })

  it('starts over when another change follows and always paints after the last one', () => {
    const paint = vi.fn()
    const repainter = createRepainter(paint, [100, 300])
    repainter.request()
    vi.advanceTimersByTime(90)
    repainter.request()
    vi.advanceTimersByTime(90)
    expect(paint).not.toHaveBeenCalled()
    vi.advanceTimersByTime(210)
    expect(paint).toHaveBeenCalledTimes(2)
  })

  it('stops pending paints', () => {
    const paint = vi.fn()
    const repainter = createRepainter(paint, [100])
    repainter.request()
    repainter.stop()
    vi.advanceTimersByTime(1000)
    expect(paint).not.toHaveBeenCalled()
  })
})
