import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECK_TIMEOUT_MS, classifyUpdateError, createUpdaterHandlers } from '../updater'

const updater = vi.hoisted(() => ({
  on: vi.fn<(event: string, handler: (...args: unknown[]) => void) => void>(),
  checkForUpdates: vi.fn<() => Promise<unknown>>(),
  checkForUpdatesPromise: null as Promise<unknown> | null,
  netSession: { closeAllConnections: vi.fn(() => Promise.resolve()) }
}))

vi.mock('electron-updater', () => ({ default: { autoUpdater: updater } }))

describe('classifyUpdateError', () => {
  it('treats connection problems as network errors', () => {
    expect(classifyUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe('network')
    expect(classifyUpdateError(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))).toBe(
      'network'
    )
    expect(classifyUpdateError(new Error('getaddrinfo EAI_AGAIN github.com'))).toBe('network')
  })

  it('treats HTTP and timeout problems as server errors', () => {
    expect(classifyUpdateError(Object.assign(new Error('x'), { statusCode: 404 }))).toBe('server')
    expect(classifyUpdateError(new Error('HttpError: 403 rate limit exceeded'))).toBe('server')
    expect(classifyUpdateError(new Error('net::ERR_TIMED_OUT'))).toBe('server')
  })

  it('falls back to other and never throws on odd input', () => {
    expect(classifyUpdateError(new Error('something odd'))).toBe('other')
    expect(classifyUpdateError(undefined)).toBe('other')
    expect(classifyUpdateError('text')).toBe('other')
  })
})

describe('update check timeout', () => {
  const log = { info: vi.fn(), error: vi.fn() }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('cuts a check that never answers and keeps the late failure out of the next result', async () => {
    let fail: (error: Error) => void = () => undefined
    updater.checkForUpdates.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    const onStatus = vi.fn()
    const handlers = createUpdaterHandlers(log)
    handlers.registerListeners(onStatus)
    const emit = (event: string, ...args: unknown[]): void =>
      updater.on.mock.calls.find(([name]) => name === event)![1](...args)
    handlers.checkNow()

    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1)
    expect(onStatus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.netSession.closeAllConnections).toHaveBeenCalledOnce()
    expect(onStatus).toHaveBeenLastCalledWith({ phase: 'error', reason: 'server', manual: true })

    updater.checkForUpdates.mockResolvedValueOnce({})
    handlers.checkNow()
    emit('update-not-available')
    expect(onStatus).toHaveBeenLastCalledWith({ phase: 'latest' })

    // 포기한 첫 요청의 연결이 뒤늦게 끊긴다.
    const late = new Error('net::ERR_EMPTY_RESPONSE')
    emit('error', late, `Cannot check for updates: ${late.message}`)
    fail(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(onStatus).toHaveBeenLastCalledWith({ phase: 'latest' })
  })

  it('reports why a check failed, also after an earlier timeout, and download failures', async () => {
    updater.checkForUpdates.mockReturnValueOnce(new Promise(() => undefined))
    const onStatus = vi.fn()
    const handlers = createUpdaterHandlers(log)
    handlers.registerListeners(onStatus)
    handlers.checkNow()
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS)
    updater.checkForUpdates.mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'))
    handlers.checkNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(onStatus).toHaveBeenLastCalledWith({ phase: 'error', reason: 'network', manual: true })

    const download = new Error('HttpError: 503')
    updater.on.mock.calls.find(([name]) => name === 'error')![1](download, 'HttpError: 503')
    expect(onStatus).toHaveBeenLastCalledWith({ phase: 'error', reason: 'server', manual: true })
  })

  it('forgets the stuck check so that checking again sends a new request', async () => {
    // electron-updater처럼, 끝나지 않은 확인이 있으면 새로 요청하지 않는다.
    const request = vi.fn(() => new Promise<unknown>(() => undefined))
    updater.checkForUpdates.mockImplementation(() => (updater.checkForUpdatesPromise ??= request()))
    const handlers = createUpdaterHandlers(log)
    handlers.registerListeners(vi.fn())
    handlers.checkNow()
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS)
    handlers.checkNow()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('gives a new check the full time even when another call came just before it', async () => {
    updater.checkForUpdates.mockReturnValue(new Promise(() => undefined))
    const handlers = createUpdaterHandlers(log)
    const onStatus = vi.fn()
    handlers.registerListeners(onStatus)
    handlers.onReadyToShow()
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1000)
    handlers.checkNow()
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1)
    expect(onStatus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onStatus).toHaveBeenCalledOnce()
  })

  it('leaves a finished check and the download that follows alone', async () => {
    updater.checkForUpdates.mockResolvedValue({})
    const handlers = createUpdaterHandlers(log)
    const onStatus = vi.fn()
    handlers.registerListeners(onStatus)
    handlers.onReadyToShow()
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS * 2)
    expect(updater.netSession.closeAllConnections).not.toHaveBeenCalled()
    expect(onStatus).not.toHaveBeenCalled()
  })
})
