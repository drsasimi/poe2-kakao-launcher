import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { initializeApp, createWindow } from '../app'
import { createUpdaterHandlers } from '../updater'
import { poe2Launch } from '../poe2launch'

interface NavigationEvent {
  preventDefault: () => void
  initiator?: unknown
}
type OpenHandler = (details: { url: string }) => {
  action: string
  overrideBrowserWindowOptions?: { webPreferences: Record<string, unknown> }
}
interface Contents {
  mainFrame: object
  getURL: Mock<() => string>
  setWindowOpenHandler: Mock<(handler: OpenHandler) => void>
  on: Mock<(event: string, handler: (...args: never[]) => void) => void>
}

const mocks = vi.hoisted(() => {
  const createContents = (): Contents => ({
    mainFrame: {},
    getURL: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    on: vi.fn()
  })
  const window = {
    on: vi.fn<(event: string, handler: () => void) => void>(),
    show: vi.fn(),
    loadURL: vi.fn(),
    isDestroyed: vi.fn<() => boolean>(),
    webContents: createContents()
  }

  return {
    createContents,
    window,
    BrowserWindow: Object.assign(
      vi.fn(function () {
        return window
      }),
      { getAllWindows: vi.fn() }
    ),
    app: {
      whenReady: vi.fn<() => Promise<void>>(),
      on: vi.fn(),
      quit: vi.fn()
    },
    dialog: { showMessageBox: vi.fn() },
    electronApp: { setAppUserModelId: vi.fn() },
    optimizer: { watchWindowShortcuts: vi.fn() },
    updater: {
      on: vi.fn<(event: string, handler: () => void) => void>(),
      checkForUpdates: vi.fn(),
      quitAndInstall: vi.fn()
    },
    log: { info: vi.fn(), error: vi.fn() }
  }
})

vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: mocks.BrowserWindow,
  dialog: mocks.dialog
}))

vi.mock('@electron-toolkit/utils', () => ({
  electronApp: mocks.electronApp,
  optimizer: mocks.optimizer
}))

vi.mock('electron-updater', () => ({
  default: { autoUpdater: mocks.updater }
}))

vi.mock('../poe2launch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../poe2launch')>()),
  poe2Launch: vi.fn()
}))

const SITE = 'https://pathofexile2.kakaogames.com/main'
const LAUNCH_URL = 'kakaogamesstarter://fakeGame%7CfakeStatus%7CfakeExe%7CfakeToken%7CfakeUser'

function emitReadyToShow(): void {
  const [, handler] = mocks.window.on.mock.calls.find(([event]) => event === 'ready-to-show')!
  handler()
}

function emitNavigation(
  url: string,
  {
    contents = mocks.window.webContents,
    event = 'will-navigate',
    initiator = contents.mainFrame as unknown
  }: { contents?: Contents; event?: string; initiator?: unknown } = {}
): ReturnType<typeof vi.fn> {
  const preventDefault = vi.fn()
  for (const [name, handler] of contents.on.mock.calls) {
    if (name !== event) continue
    ;(handler as unknown as (event: NavigationEvent, url: string) => void)(
      { preventDefault, initiator },
      url
    )
  }
  return preventDefault
}

function openWindow(url: string, contents = mocks.window.webContents): ReturnType<OpenHandler> {
  return contents.setWindowOpenHandler.mock.calls[0][0]({ url })
}

function createPopup(parent = mocks.window.webContents): Contents {
  const contents = mocks.createContents()
  const [, handler] = parent.on.mock.calls.find(([event]) => event === 'did-create-window')!
  ;(handler as unknown as (popup: { webContents: Contents }) => void)({ webContents: contents })
  return contents
}

describe('initializeApp', () => {
  let ready: Promise<void>
  let resolveReady: () => void

  beforeEach(() => {
    vi.resetAllMocks()
    ready = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    mocks.app.whenReady.mockReturnValue(ready)
  })

  it('keeps the production identity and updater lifecycle', async () => {
    initializeApp(createUpdaterHandlers(mocks.log))

    expect(mocks.updater.on.mock.calls.map(([event]) => event)).toEqual([
      'checking-for-update',
      'error',
      'update-downloaded'
    ])
    expect(mocks.BrowserWindow).not.toHaveBeenCalled()

    resolveReady()
    await ready

    expect(mocks.electronApp.setAppUserModelId).toHaveBeenCalledWith('com.drsasimi.poe2launcher')
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
    emitReadyToShow()
    expect(mocks.window.show).toHaveBeenCalledOnce()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledOnce()

    const [, updateDownloaded] = mocks.updater.on.mock.calls.find(
      ([event]) => event === 'update-downloaded'
    )!
    updateDownloaded()
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
  })
})

describe('createWindow', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.window.webContents.getURL.mockReturnValue(SITE)
    mocks.window.isDestroyed.mockReturnValue(false)
    vi.mocked(poe2Launch).mockResolvedValue()
    createWindow()
  })

  it('does not expose a preload script to the site or its popups', () => {
    const [options] = mocks.BrowserWindow.mock.calls[0] as unknown as [
      { webPreferences: Record<string, unknown> }
    ]
    const popup = openWindow('https://member.kakaogames.com/login').overrideBrowserWindowOptions!

    for (const preferences of [options.webPreferences, popup.webPreferences]) {
      expect(preferences).toMatchObject({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      })
      expect(preferences).not.toHaveProperty('preload')
    }
  })

  describe('launch requests', () => {
    it('cancels the navigation and forwards the original URL to poe2Launch', () => {
      const preventDefault = emitNavigation(LAUNCH_URL)

      expect(preventDefault).toHaveBeenCalledOnce()
      expect(poe2Launch).toHaveBeenCalledExactlyOnceWith(mocks.window, LAUNCH_URL)
      expect(preventDefault).toHaveBeenCalledBefore(vi.mocked(poe2Launch))
    })

    it.each([
      ['another frame', {}],
      ['an unknown initiator', null]
    ])('cancels but ignores a request from %s', (_, initiator) => {
      const preventDefault = emitNavigation(LAUNCH_URL, { initiator })

      expect(preventDefault).toHaveBeenCalledOnce()
      expect(poe2Launch).not.toHaveBeenCalled()
    })

    it.each(['https://example.invalid/?next=kakaogames.com', 'http://www.kakaogames.com/', ''])(
      'cancels but ignores a request while the main page is "%s"',
      (page) => {
        mocks.window.webContents.getURL.mockReturnValue(page)

        expect(emitNavigation(LAUNCH_URL)).toHaveBeenCalledOnce()
        expect(poe2Launch).not.toHaveBeenCalled()
      }
    )

    it('shows an error without logging the failure message', async () => {
      const error = Object.assign(new Error('spawn failed fakeToken'), { code: 'ENOENT' })
      vi.mocked(poe2Launch).mockRejectedValue(error)

      emitNavigation(LAUNCH_URL)
      await vi.waitFor(() => expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce())

      expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(
        mocks.window,
        expect.objectContaining({ type: 'error' })
      )
      expect(vi.mocked(console.error).mock.calls).toEqual([['Launch failed:', 'ENOENT']])
    })

    it('does not show an error on a closed window', async () => {
      mocks.window.isDestroyed.mockReturnValue(true)
      vi.mocked(poe2Launch).mockRejectedValue(new Error('closed'))

      emitNavigation(LAUNCH_URL)
      await vi.waitFor(() => expect(console.error).toHaveBeenCalledOnce())

      expect(mocks.dialog.showMessageBox).not.toHaveBeenCalled()
    })
  })

  describe('navigation', () => {
    it.each([SITE, 'https://example.invalid/path/kakaogamesstarter://fake'])(
      'does not intercept %s',
      (url) => {
        expect(emitNavigation(url)).not.toHaveBeenCalled()
        expect(poe2Launch).not.toHaveBeenCalled()
      }
    )

    it.each(['will-navigate', 'will-redirect'])('blocks http pages on %s', (event) => {
      const url = 'http://www.kakaogames.com/'

      expect(emitNavigation(url, { event })).toHaveBeenCalledOnce()
      expect(emitNavigation(url, { event, contents: createPopup() })).toHaveBeenCalledOnce()
    })
  })

  describe('popups', () => {
    it.each(['https://kakaogames.com/', 'https://member.kakaogames.com/login'])(
      'opens %s',
      (url) => {
        expect(openWindow(url).action).toBe('allow')
      }
    )

    it.each([
      'http://member.kakaogames.com/login',
      'https://example.invalid/?next=kakaogames.com',
      'https://kakaogames.com.example.invalid/',
      'https://examplekakaogames.com/',
      'not a url'
    ])('does not open %s', (url) => {
      expect(openWindow(url).action).toBe('deny')
    })

    it('lets a login popup move to and open other https pages, but not http ones', () => {
      const popup = createPopup()
      const nested = createPopup(popup)

      for (const contents of [popup, nested]) {
        expect(emitNavigation('https://accounts.example.invalid/', { contents })).not.toBeCalled()
        expect(openWindow('https://identity.example.invalid/', contents).action).toBe('allow')
        expect(openWindow('http://identity.example.invalid/', contents).action).toBe('deny')
      }
    })
  })
})
