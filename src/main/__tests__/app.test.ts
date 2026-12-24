import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  initializeApp,
  createWindow,
  KEYBOARD_HEIGHT,
  TOOLBAR_HEIGHT,
  type LauncherState
} from '../app'
import { createUpdaterHandlers } from '../updater'
import { onGameRunningChange, poe2Launch } from '../poe2launch'
import { DEFAULT_SETTINGS, loadSettings, updateSettings } from '../settings'
import { HOME_URL } from '../navigation'

type Handler = (...args: unknown[]) => void

const mocks = vi.hoisted(() => {
  const makeEmitter = (): {
    on: ReturnType<typeof vi.fn>
    once: (event: string, handler: Handler) => void
    emit: (event: string, ...args: unknown[]) => void
  } => {
    const on = vi.fn()
    return {
      on,
      once: (event, handler): void => {
        let done = false
        on(event, (...args: unknown[]) => {
          if (!done) handler(...args)
          done = true
        })
      },
      emit: (event, ...args): void => {
        for (const [name, handler] of on.mock.calls) {
          if (name === event) (handler as Handler)(...args)
        }
      }
    }
  }
  const windowEvents = makeEmitter()
  const toolbarEvents = makeEmitter()
  const contentEvents = makeEmitter()
  const ipcHandlers = new Map<string, Handler>()

  const toolbar = {
    on: toolbarEvents.on,
    send: vi.fn(),
    focus: vi.fn(),
    invalidate: vi.fn(),
    isDestroyed: vi.fn(() => false),
    ipc: { handle: vi.fn((channel: string, handler: Handler) => ipcHandlers.set(channel, handler)) }
  }
  const window = {
    on: windowEvents.on,
    once: windowEvents.once,
    show: vi.fn(),
    loadFile: vi.fn(() => Promise.resolve()),
    loadURL: vi.fn(() => Promise.resolve()),
    isDestroyed: vi.fn(() => false),
    getContentBounds: vi.fn(() => ({ x: 0, y: 0, width: 1280, height: 800 })),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    webContents: toolbar
  }
  const content = {
    on: contentEvents.on,
    once: contentEvents.once,
    mainFrame: {},
    ipc: { on: vi.fn() },
    setWindowOpenHandler: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    reload: vi.fn(),
    setZoomFactor: vi.fn(),
    getURL: vi.fn(() => ''),
    isDestroyed: vi.fn(() => false),
    close: vi.fn(),
    focus: vi.fn(),
    canGoBack: vi.fn(() => false),
    goBack: vi.fn(),
    clearHistory: vi.fn(),
    sendInputEvent: vi.fn(),
    session: { cookies: { flushStore: vi.fn(() => Promise.resolve()) } }
  }
  const view = { webContents: content, setBounds: vi.fn(), setVisible: vi.fn() }
  const makePopupView = (webContents: unknown): Record<string, ReturnType<typeof vi.fn>> =>
    ({
      webContents,
      setBounds: vi.fn(),
      setVisible: vi.fn(),
      setBackgroundColor: vi.fn()
    }) as never

  return {
    windowEvents,
    toolbarEvents,
    contentEvents,
    ipcHandlers,
    window,
    content,
    view,
    BrowserWindow: Object.assign(
      vi.fn(function () {
        return window
      }),
      { getAllWindows: vi.fn(), getFocusedWindow: vi.fn<() => unknown>(() => window) }
    ),
    // 팝업은 이미 만들어진 페이지(webContents)를 받아 새 화면으로 감싼다.
    WebContentsView: vi.fn(function (options: { webContents?: unknown }) {
      return options.webContents ? makePopupView(options.webContents) : view
    }),
    dialog: { showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })) },
    shell: { openExternal: vi.fn(() => Promise.resolve()) },
    app: {
      getVersion: vi.fn(() => '0.1.14'),
      whenReady: vi.fn<() => Promise<void>>(),
      on: vi.fn(),
      quit: vi.fn()
    },
    Menu: { setApplicationMenu: vi.fn() },
    nativeTheme: { themeSource: 'system' },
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
  WebContentsView: mocks.WebContentsView,
  dialog: mocks.dialog,
  Menu: mocks.Menu,
  shell: mocks.shell,
  nativeTheme: mocks.nativeTheme
}))

vi.mock('@electron-toolkit/utils', () => ({
  electronApp: mocks.electronApp,
  optimizer: mocks.optimizer,
  is: { dev: false }
}))

vi.mock('electron-updater', () => ({
  default: { autoUpdater: mocks.updater }
}))

vi.mock('../poe2launch', () => ({
  poe2Launch: vi.fn(),
  onGameRunningChange: vi.fn((): (() => void) => () => undefined)
}))

vi.mock('../settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../settings')>()
  return {
    ...actual,
    loadSettings: vi.fn(() => ({ ...actual.DEFAULT_SETTINGS })),
    updateSettings: vi.fn()
  }
})

const LAUNCH_URL = 'kakaogamesstarter://fakeGame%7CfakeStatus%7CfakeExe%7CfakeToken%7CfakeUser'

function navigate(url: string, initiator: unknown = mocks.content.mainFrame): Handler {
  const preventDefault = vi.fn()
  mocks.contentEvents.emit('will-navigate', { preventDefault, initiator }, url)
  return preventDefault
}

function action(name: string, value?: unknown): void {
  mocks.ipcHandlers.get('launcher:action')!({}, name, value)
}

function gamepad(name: string): void {
  mocks.ipcHandlers.get('launcher:gamepad')!({}, name)
}

function siteIpc(channel: string): Handler {
  return mocks.content.ipc.on.mock.calls.find(([name]) => name === channel)![1] as Handler
}

type OpenHandler = (details: { url: string }) => {
  action: string
  outlivesOpener?: boolean
  createWindow?: (options: Record<string, unknown>) => unknown
  overrideBrowserWindowOptions?: { webPreferences?: Record<string, unknown> }
}

interface FakePopup {
  contents: Record<
    | 'on'
    | 'once'
    | 'close'
    | 'focus'
    | 'reload'
    | 'isDestroyed'
    | 'sendInputEvent'
    | 'setWindowOpenHandler',
    ReturnType<typeof vi.fn>
  > & {
    focusedFrame?: { parent: unknown; processId?: number } | null
    mainFrame: { processId: number }
    debugger: Record<'attach' | 'detach' | 'sendCommand', ReturnType<typeof vi.fn>>
  }
  view: Record<string, ReturnType<typeof vi.fn>>
  viewOptions: { webContents: unknown; webPreferences: unknown }
  emit: (event: string, ...args: unknown[]) => void
  ipc: (channel: string, event?: unknown, ...args: unknown[]) => void
  openHandler: OpenHandler
}

// Electron이 하는 일을 흉내 낸다. 창을 열어도 되는지 묻고, 허용되면 새 페이지를 createWindow에 넘긴다.
function openPopup(
  url = 'https://member.kakaogames.com/login',
  handler = mocks.content.setWindowOpenHandler.mock.calls.at(-1)![0] as OpenHandler
): FakePopup {
  const response = handler({ url })
  expect(response.action).toBe('allow')
  const listeners: Array<[string, Handler]> = []
  const ipcListeners: Array<[string, Handler]> = []
  const run = (list: Array<[string, Handler]>, name: string, args: unknown[]): void =>
    list.filter(([event]) => event === name).forEach(([, listener]) => listener(...args))
  let destroyed = false
  const listen = vi.fn((event: string, listener: Handler) => listeners.push([event, listener]))
  const contents: FakePopup['contents'] & { ipc: unknown } = {
    on: listen,
    once: listen,
    ipc: { on: vi.fn((name: string, listener: Handler) => ipcListeners.push([name, listener])) },
    isDestroyed: vi.fn(() => destroyed),
    close: vi.fn(() => {
      destroyed = true
      run(listeners, 'destroyed', [])
    }),
    focus: vi.fn(),
    reload: vi.fn(),
    sendInputEvent: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    mainFrame: { processId: 1 },
    debugger: { attach: vi.fn(), detach: vi.fn(), sendCommand: vi.fn(() => Promise.resolve()) }
  }
  const returned = response.createWindow!({
    ...response.overrideBrowserWindowOptions,
    webContents: contents
  })
  expect(returned).toBe(contents)
  return {
    contents,
    view: mocks.WebContentsView.mock.results.at(-1)!.value as FakePopup['view'],
    viewOptions: mocks.WebContentsView.mock.calls.at(-1)![0] as FakePopup['viewOptions'],
    emit: (event, ...args) => run(listeners, event, args),
    ipc: (channel, event = {}, ...args) => run(ipcListeners, channel, [event, ...args]),
    openHandler: contents.setWindowOpenHandler.mock.calls[0][0] as OpenHandler
  }
}

function lastState(): LauncherState {
  const calls = mocks.window.webContents.send.mock.calls
  return calls[calls.length - 1][1] as LauncherState
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.ipcHandlers.clear()
  mocks.window.isDestroyed.mockReturnValue(false)
  mocks.content.isDestroyed.mockReturnValue(false)
  mocks.content.canGoBack.mockReturnValue(false)
  mocks.content.getURL.mockReturnValue(HOME_URL)
  mocks.BrowserWindow.getFocusedWindow.mockReturnValue(mocks.window)
})

describe('initializeApp', () => {
  let ready: Promise<void>
  let resolveReady: () => void

  beforeEach(() => {
    ready = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    mocks.app.whenReady.mockReturnValue(ready)
  })

  it('keeps the production identity and asks before installing a downloaded update', async () => {
    initializeApp(createUpdaterHandlers(mocks.log))

    expect(mocks.updater.on.mock.calls.map(([event]) => event)).toEqual([
      'checking-for-update',
      'update-available',
      'update-not-available',
      'download-progress',
      'error',
      'update-downloaded'
    ])

    resolveReady()
    await ready

    expect(mocks.electronApp.setAppUserModelId).toHaveBeenCalledWith('com.drsasimi.poe2launcher')
    // 기본 메뉴가 남아 있으면 Ctrl+W가 종료 확인 없이 런처를 닫는다.
    expect(mocks.Menu.setApplicationMenu).toHaveBeenCalledWith(null)
    mocks.windowEvents.emit('ready-to-show')
    // Proton에서는 두 번 오기도 한다.
    mocks.windowEvents.emit('ready-to-show')
    expect(mocks.window.show).toHaveBeenCalledOnce()
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledOnce()

    const [, updateDownloaded] = mocks.updater.on.mock.calls.find(
      ([event]) => event === 'update-downloaded'
    )!
    updateDownloaded()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    expect(lastState()).toMatchObject({ updateAvailable: true, updateReady: true })

    action('installUpdate')
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('refuses to restart for an update while a game launch is busy', async () => {
    initializeApp(createUpdaterHandlers(mocks.log), () => true)
    resolveReady()
    await ready

    mocks.updater.on.mock.calls.find(([event]) => event === 'update-downloaded')![1]()
    action('installUpdate')

    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce()
  })
})

describe('createWindow', () => {
  beforeEach(() => {
    createWindow()
  })

  it('places the official site below the local toolbar at 90% zoom and loads /main', () => {
    expect((mocks.WebContentsView.mock.calls[0] as unknown[])[0]).toMatchObject({
      webPreferences: { zoomFactor: 0.9 }
    })
    expect(mocks.view.setBounds).toHaveBeenCalledWith({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width: 1280,
      height: 800 - TOOLBAR_HEIGHT
    })
    expect(mocks.content.loadURL).toHaveBeenCalledWith(HOME_URL)
    expect(mocks.window.loadFile).toHaveBeenCalledOnce()
  })

  it('shows the official site in the light theme regardless of the system theme', () => {
    expect(mocks.nativeTheme.themeSource).toBe('light')
  })

  it('cancels a launch navigation and forwards the original URL to poe2Launch', () => {
    expect(navigate(LAUNCH_URL)).toHaveBeenCalledOnce()
    expect(poe2Launch).toHaveBeenCalledExactlyOnceWith(
      mocks.window,
      LAUNCH_URL,
      expect.any(Function)
    )
  })

  it.each([
    ['another frame', {}],
    ['an unknown initiator', null]
  ])('cancels but ignores a launch request from %s', (_, initiator) => {
    vi.spyOn(console, 'log').mockImplementationOnce(() => undefined)
    expect(navigate(LAUNCH_URL, initiator)).toHaveBeenCalledOnce()
    expect(poe2Launch).not.toHaveBeenCalled()
  })

  it('cancels but ignores a launch request while the site shows another domain', () => {
    vi.spyOn(console, 'log').mockImplementationOnce(() => undefined)
    mocks.content.getURL.mockReturnValue('https://example.invalid/?next=kakaogames.com')
    expect(navigate(LAUNCH_URL)).toHaveBeenCalledOnce()
    expect(poe2Launch).not.toHaveBeenCalled()
  })

  it.each([
    'https://pathofexile2.kakaogames.com/main',
    'https://example.invalid/path/kakaogamesstarter://fake'
  ])('does not intercept %s', (url) => {
    expect(navigate(url)).not.toHaveBeenCalled()
    expect(poe2Launch).not.toHaveBeenCalled()
  })

  it.each(['will-navigate', 'will-redirect'])(
    'blocks http pages in the site and its popups on %s',
    (event) => {
      const login = openPopup()
      const verify = openPopup('https://identity.example/verify', login.openHandler)
      for (const emit of [mocks.contentEvents.emit, login.emit, verify.emit]) {
        const secure = { preventDefault: vi.fn() }
        emit(event, secure, 'https://accounts.example.invalid/')
        expect(secure.preventDefault).not.toHaveBeenCalled()
        const plain = { preventDefault: vi.fn() }
        emit(event, plain, 'http://www.kakaogames.com/')
        expect(plain.preventDefault).toHaveBeenCalledOnce()
      }
    }
  )

  it('goes back when possible and home otherwise', () => {
    action('back')
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(HOME_URL)

    mocks.content.canGoBack.mockReturnValue(true)
    action('back')
    expect(mocks.content.goBack).toHaveBeenCalledOnce()
  })

  it('shows a recoverable error for main-frame load failures and retries the failed URL', () => {
    const failed = 'https://pathofexile2.kakaogames.com/news/fake'
    mocks.contentEvents.emit('did-fail-load', {}, -106, 'ERR_INTERNET_DISCONNECTED', failed, true)

    expect(lastState().error).toEqual({ kind: 'load', description: 'ERR_INTERNET_DISCONNECTED' })
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(false)

    action('retry')
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(failed)
    expect(lastState().error).toBeNull()
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)
  })

  it('ignores aborted and sub-frame load failures', () => {
    mocks.contentEvents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://x.invalid', true)
    mocks.contentEvents.emit('did-fail-load', {}, -106, 'ERR', 'https://x.invalid', false)
    expect(mocks.window.webContents.send).not.toHaveBeenCalled()
  })

  it('shows an error when the page renderer crashes and clears it after navigating', () => {
    mocks.contentEvents.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(lastState().error).toEqual({ kind: 'crash', description: 'crashed' })

    mocks.contentEvents.emit('did-navigate')
    expect(lastState().error).toBeNull()
  })

  it('keeps zoom fixed at 90% and persists the preferred client from the toolbar', () => {
    const zoomKey = { preventDefault: vi.fn() }
    mocks.contentEvents.emit('before-input-event', zoomKey, {
      type: 'keyDown',
      key: '=',
      alt: false,
      control: true
    })
    expect(zoomKey.preventDefault).toHaveBeenCalledOnce()
    mocks.contentEvents.emit('zoom-changed', {}, 'in')
    expect(mocks.content.setZoomFactor).toHaveBeenLastCalledWith(0.9)

    action('setPreferredClient', 'ask')
    expect(updateSettings).toHaveBeenLastCalledWith({ preferredClient: 'ask' })
    action('setPreferredClient', 'bogus')
    expect(updateSettings).toHaveBeenCalledOnce()
    expect(lastState().preferredClient).toBe('ask')
  })

  it('rests the official site while the game runs and restores it when the game exits', async () => {
    const [listener] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!

    listener(true)
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith('about:blank')
    expect(lastState()).toMatchObject({ resting: true, gameRunning: true })
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(false)

    listener(false)
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(HOME_URL)
    expect(lastState()).toMatchObject({ resting: false, gameRunning: false })
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)
    await Promise.resolve()
    expect(mocks.content.clearHistory).toHaveBeenCalledOnce()

    listener(true)
    action('togglePanel')
    action('home')
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(HOME_URL)
    expect(lastState()).toMatchObject({ resting: false, panelOpen: false, gameRunning: true })
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)
    const loads = mocks.content.loadURL.mock.calls.length
    listener(false)
    expect(mocks.content.loadURL.mock.calls.length).toBe(loads)
  })

  it('runs gamepad navigation only while a launcher window is focused and no game runs', () => {
    gamepad('home')
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(HOME_URL)
    gamepad('reload')
    expect(mocks.content.reload).toHaveBeenCalledOnce()
    gamepad('focusToolbar')
    expect(mocks.window.webContents.focus).toHaveBeenCalledOnce()
    gamepad('togglePanel')
    expect(lastState().panelOpen).toBe(false)

    mocks.BrowserWindow.getFocusedWindow.mockReturnValue(null)
    gamepad('reload')
    expect(mocks.content.reload).toHaveBeenCalledOnce()

    mocks.BrowserWindow.getFocusedWindow.mockReturnValue(mocks.window)
    const [listener] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!
    listener(true)
    action('home')
    const loads = mocks.content.loadURL.mock.calls.length
    gamepad('home')
    gamepad('back')
    expect(mocks.content.loadURL.mock.calls.length).toBe(loads)

    listener(false)
    gamepad('reload')
    expect(mocks.content.reload).toHaveBeenCalledTimes(2)
  })

  it('handles navigation shortcuts from the page', () => {
    const preventDefault = vi.fn()
    mocks.contentEvents.emit(
      'before-input-event',
      { preventDefault },
      { type: 'keyDown', key: 'F5', alt: false, control: false }
    )
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(mocks.content.reload).toHaveBeenCalledOnce()
  })

  it('moves between settings and the quit prompt with one press each', () => {
    action('togglePanel')
    action('quit')
    expect(lastState()).toMatchObject({ panelOpen: false, quitPrompt: 'confirm' })
    action('togglePanel')
    expect(lastState()).toMatchObject({ panelOpen: true, quitPrompt: null })
    action('togglePanel')
    expect(lastState()).toMatchObject({ panelOpen: false, quitPrompt: null })
  })

  it('closes only the settings when going back, whichever way it is pressed', () => {
    mocks.content.canGoBack.mockReturnValue(true)
    const popup = openPopup()
    const pressBack: Array<() => void> = [
      (): void => action('back'),
      (): void => gamepad('back'),
      (): void =>
        mocks.toolbarEvents.emit(
          'before-input-event',
          { preventDefault: vi.fn() },
          { type: 'keyDown', key: 'ArrowLeft', alt: true, control: false }
        )
    ]
    for (const press of pressBack) {
      action('togglePanel')
      expect(lastState().panelOpen).toBe(true)
      press()
      expect(lastState()).toMatchObject({ panelOpen: false, popupOpen: true })
    }
    expect(popup.contents.close).not.toHaveBeenCalled()
    expect(mocks.content.goBack).not.toHaveBeenCalled()
  })

  it('shows the site again when reloading from the settings', () => {
    action('togglePanel')
    action('reload')
    expect(lastState().panelOpen).toBe(false)
    expect(mocks.content.reload).toHaveBeenCalledOnce()
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)
  })

  it('does not let the site resize the main window', () => {
    const resize = { preventDefault: vi.fn() }
    mocks.contentEvents.emit('content-bounds-updated', resize)
    expect(resize.preventDefault).toHaveBeenCalledOnce()
  })

  it('ignores unknown toolbar actions', () => {
    action('bogus')
    expect(mocks.window.webContents.send).not.toHaveBeenCalled()
  })

  function openPicker(
    candidates = [
      {
        installPath: 'Z:\\compatdata\\123\\pfx\\drive_c\\Kakaogames\\Path of Exile2',
        steamItem: '123',
        displayPath: 'C:\\Kakaogames\\Path of Exile2'
      }
    ]
  ): Promise<unknown> {
    navigate(LAUNCH_URL)
    return vi.mocked(poe2Launch).mock.calls.at(-1)![2](candidates)
  }

  it('hides the remote site and accepts only a current main-issued candidate id', async () => {
    action('selectInstall', 'C:\\arbitrary')
    expect(mocks.window.webContents.send).not.toHaveBeenCalled()
    const selection = openPicker()
    const rows = lastState().installPrompt!
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      label: 'C:\\Kakaogames\\Path of Exile2',
      detail: expect.stringContaining('다른 Steam 항목에 설치됨 · 동작 미확인')
    })
    expect(rows[0]).not.toHaveProperty('installPath')
    expect(rows.at(-1)).toMatchObject({ label: '취소', safe: true })
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(false)
    expect(mocks.window.webContents.focus).toHaveBeenCalledOnce()
    action('selectInstall', 'C:\\arbitrary')
    mocks.contentEvents.emit(
      'before-input-event',
      { preventDefault: vi.fn() },
      { type: 'keyDown', key: 'BrowserBack' }
    )
    expect(lastState().installPrompt).not.toBeNull()
    action('selectInstall', rows[0].id)
    await expect(selection).resolves.toEqual({
      kind: 'candidate',
      installPath: 'Z:\\compatdata\\123\\pfx\\drive_c\\Kakaogames\\Path of Exile2'
    })
    expect(lastState().installPrompt).toBeNull()
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)

    const next = openPicker([])
    expect(lastState().installPrompt).toHaveLength(3)
    action('selectInstall', rows[0].id)
    expect(lastState().installPrompt).not.toBeNull()
    action('selectInstall', lastState().installPrompt!.at(-1)!.id)
    await expect(next).resolves.toEqual({ kind: 'cancel' })
  })

  it('only accepts picker gamepad input when focused and from the allow-list', async () => {
    const selection = openPicker()
    const candidateId = lastState().installPrompt![0].id
    const gamepadWithValue = (name: string, value: unknown): void => {
      mocks.ipcHandlers.get('launcher:gamepad')!({}, name, value)
    }
    gamepadWithValue('selectInstall', 'invalid')
    gamepad('installUpdate')
    gamepad('home')
    expect(lastState().installPrompt).not.toBeNull()
    mocks.BrowserWindow.getFocusedWindow.mockReturnValue(null)
    gamepadWithValue('selectInstall', candidateId)
    gamepad('back')
    expect(lastState().installPrompt).not.toBeNull()
    mocks.BrowserWindow.getFocusedWindow.mockReturnValue(mocks.window)
    gamepad('back')
    await expect(selection).resolves.toEqual({ kind: 'cancel' })
    expect(mocks.content.goBack).not.toHaveBeenCalled()

    const next = openPicker()
    gamepadWithValue('selectInstall', lastState().installPrompt![0].id)
    await expect(next).resolves.toMatchObject({ kind: 'candidate' })
  })

  it('resolves the empty picker setup and manual choices and cancels on window close', async () => {
    const setup = openPicker([])
    action('selectInstall', lastState().installPrompt![0].id)
    await expect(setup).resolves.toEqual({ kind: 'setup' })

    const manual = openPicker([])
    action('selectInstall', lastState().installPrompt![1].id)
    await expect(manual).resolves.toEqual({ kind: 'manual' })

    const pending = openPicker([])
    mocks.windowEvents.emit('closed')
    await expect(pending).resolves.toEqual({ kind: 'cancel' })
  })

  it('quits only after confirmation and lets any other control cancel the prompt', () => {
    action('confirmQuit')
    expect(mocks.app.quit).not.toHaveBeenCalled()

    action('quit')
    expect(lastState().quitPrompt).toBe('confirm')
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(false)
    action('back')
    expect(lastState().quitPrompt).toBeNull()
    expect(mocks.content.goBack).not.toHaveBeenCalled()
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)

    action('quit')
    action('cancelQuit')
    expect(lastState().quitPrompt).toBeNull()
    expect(mocks.app.quit).not.toHaveBeenCalled()

    action('togglePanel')
    action('quit')
    expect(lastState()).toMatchObject({ quitPrompt: 'confirm', panelOpen: false })
    action('confirmQuit')
    expect(mocks.app.quit).toHaveBeenCalledOnce()
  })

  it('clears the "cannot quit now" notice when the game ends', () => {
    const [listener] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!
    listener(true)
    action('quit')
    expect(lastState().quitPrompt).toBe('blocked')
    listener(false)
    expect(lastState()).toMatchObject({ quitPrompt: null, resting: false })

    // 게임 중에 사용자가 사이트를 다시 열어 둔 경우
    listener(true)
    action('home')
    action('quit')
    expect(lastState()).toMatchObject({ quitPrompt: 'blocked', resting: false })
    listener(false)
    expect(lastState().quitPrompt).toBeNull()
    expect(mocks.view.setVisible).toHaveBeenLastCalledWith(true)
  })

  it('blocks quitting while the game runs or a launch is in progress', () => {
    const [listener] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!
    action('quit')
    listener(true)
    expect(lastState().quitPrompt).toBe('blocked')
    action('confirmQuit')
    expect(mocks.app.quit).not.toHaveBeenCalled()
    action('cancelQuit')
    action('quit')
    expect(lastState().quitPrompt).toBe('blocked')

    let busy = true
    createWindow({ isLaunchBusy: () => busy })
    action('quit')
    expect(lastState().quitPrompt).toBe('blocked')
    action('cancelQuit')
    busy = false
    action('quit')
    busy = true
    action('confirmQuit')
    expect(lastState().quitPrompt).toBe('blocked')
    expect(mocks.app.quit).not.toHaveBeenCalled()
  })
})

describe('site popups', () => {
  beforeEach(() => {
    createWindow()
  })

  it('gives the text field script to Kakao pages only', () => {
    const [site] = mocks.WebContentsView.mock.calls[0] as unknown as [{ webPreferences: unknown }]
    const login = openPopup()
    const verify = openPopup('https://identity.example/verify', login.openHandler)
    for (const { webPreferences } of [site, login.viewOptions, verify.viewOptions]) {
      expect(webPreferences).toMatchObject({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      })
    }
    for (const { webPreferences } of [site, login.viewOptions]) {
      expect(webPreferences).toMatchObject({ preload: expect.stringContaining('index.cjs') })
    }
    expect(verify.viewOptions.webPreferences).not.toHaveProperty('preload')
  })

  it('opens inside the main window below the toolbar', () => {
    const popup = openPopup()
    expect(mocks.BrowserWindow).toHaveBeenCalledOnce()
    expect(mocks.window.contentView.addChildView).toHaveBeenLastCalledWith(popup.view)
    // webPreferences를 빠뜨리면 preload가 사라져 로그인 창에서 키보드가 자동으로 열리지 않는다.
    expect(popup.viewOptions.webContents).toBe(popup.contents)
    // 검정이면 배경색이 없는 카카오 로그인 페이지의 어두운 글씨가 보이지 않는다.
    expect(popup.view.setBackgroundColor).toHaveBeenCalledWith('#ffffff')
    const area = { x: 0, y: TOOLBAR_HEIGHT, width: 1280, height: 800 - TOOLBAR_HEIGHT }
    expect(popup.view.setBounds).toHaveBeenLastCalledWith(area)
    expect(popup.contents.focus).toHaveBeenCalled()
    expect(lastState().popupOpen).toBe(true)

    mocks.window.getContentBounds.mockReturnValueOnce({ x: 0, y: 0, width: 1000, height: 600 })
    mocks.window.getContentBounds.mockReturnValueOnce({ x: 0, y: 0, width: 1000, height: 600 })
    mocks.windowEvents.emit('resize')
    expect(popup.view.setBounds).toHaveBeenLastCalledWith({ ...area, width: 1000, height: 552 })
  })

  it.each([
    'http://member.kakaogames.com/login',
    'https://example.invalid/?next=kakaogames.com',
    'https://kakaogames.com.example.invalid/'
  ])('refuses a window from the site to %s', (url) => {
    const handler = mocks.content.setWindowOpenHandler.mock.calls[0][0] as OpenHandler
    expect(handler({ url }).action).toBe('deny')
  })

  it('refuses http windows from a popup', () => {
    expect(openPopup().openHandler({ url: 'http://identity.example/' }).action).toBe('deny')
  })

  it('closes only the top popup with Back, Escape or the page itself', () => {
    const first = openPopup()
    const second = openPopup('https://accounts.kakao.com/login', first.openHandler)
    expect(first.view.setVisible).toHaveBeenLastCalledWith(false)
    expect(second.view.setVisible).toHaveBeenLastCalledWith(true)

    action('back')
    expect(second.contents.close).toHaveBeenCalledOnce()
    expect(mocks.window.contentView.removeChildView).toHaveBeenLastCalledWith(second.view)
    expect(first.contents.close).not.toHaveBeenCalled()
    expect(first.view.setVisible).toHaveBeenLastCalledWith(true)
    expect(first.contents.focus).toHaveBeenCalled()
    expect(mocks.content.goBack).not.toHaveBeenCalled()

    const escape = { preventDefault: vi.fn() }
    first.emit('before-input-event', escape, { type: 'keyDown', key: 'Escape' })
    expect(escape.preventDefault).toHaveBeenCalledOnce()
    expect(first.contents.close).toHaveBeenCalledOnce()
    expect(lastState().popupOpen).toBe(false)
    expect(mocks.content.focus).toHaveBeenCalled()

    // 페이지가 부른 window.close()는 메인 창이 아니라 그 팝업만 닫는다.
    openPopup().contents.close()
    expect(mocks.content.close).not.toHaveBeenCalled()
    expect(lastState().popupOpen).toBe(false)
  })

  it('closes every popup when going home', () => {
    const first = openPopup()
    const second = openPopup('https://accounts.kakao.com/login', first.openHandler)
    action('home')
    expect(first.contents.close).toHaveBeenCalledOnce()
    expect(second.contents.close).toHaveBeenCalledOnce()
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(HOME_URL)
    expect(lastState().popupOpen).toBe(false)
  })

  it('keeps a nested popup when its opener closes', () => {
    const login = openPopup()
    expect(login.openHandler({ url: 'https://identity.example/verify' })).toMatchObject({
      action: 'allow',
      outlivesOpener: true
    })

    const verify = openPopup('https://identity.example/verify', login.openHandler)
    login.contents.close()
    expect(verify.contents.close).not.toHaveBeenCalled()
    expect(verify.view.setVisible).toHaveBeenLastCalledWith(true)
    expect(lastState().popupOpen).toBe(true)
  })

  it('hides popups behind the settings and the quit prompt and brings them back', () => {
    const popup = openPopup()
    for (const [open, close] of [
      ['togglePanel', 'togglePanel'],
      ['quit', 'cancelQuit']
    ]) {
      action(open)
      expect(popup.view.setVisible).toHaveBeenLastCalledWith(false)
      action(close)
      expect(popup.view.setVisible).toHaveBeenLastCalledWith(true)
    }
    expect(popup.contents.close).not.toHaveBeenCalled()
  })

  it('leaves focus on the settings when a popup opens, navigates or closes behind them', async () => {
    action('togglePanel')
    const popup = openPopup()
    expect(popup.contents.focus).not.toHaveBeenCalled()
    // 페이지가 주소를 바꾸면 Electron이 가려진 팝업에도 포커스를 준다.
    popup.emit('focus')
    await new Promise((resolve) => setImmediate(resolve))
    expect(mocks.window.webContents.focus).toHaveBeenCalledOnce()

    mocks.content.focus.mockClear()
    popup.contents.close()
    expect(mocks.content.focus).not.toHaveBeenCalled()
    expect(lastState()).toMatchObject({ panelOpen: true, popupOpen: false })
  })

  it('gives focus back to the top popup when a page behind it navigates', async () => {
    const settle = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve))
    const login = openPopup()
    const verify = openPopup('https://identity.example/verify', login.openHandler)
    verify.contents.focus.mockClear()
    verify.emit('focus')
    await settle()
    expect(verify.contents.focus).not.toHaveBeenCalled()

    mocks.contentEvents.emit('focus')
    await settle()
    expect(verify.contents.focus).toHaveBeenCalledTimes(1)
    login.emit('focus')
    await settle()
    expect(verify.contents.focus).toHaveBeenCalledTimes(2)
  })

  it('leaves focus on the toolbar when it was in use and a page behind a popup navigates', async () => {
    const settle = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve))
    const popup = openPopup()
    popup.contents.focus.mockClear()
    mocks.toolbarEvents.emit('focus')
    mocks.contentEvents.emit('focus')
    await settle()
    expect(mocks.window.webContents.focus).toHaveBeenCalledOnce()
    expect(popup.contents.focus).not.toHaveBeenCalled()

    // 사용자가 팝업으로 돌아간 뒤에는 다시 팝업이 포커스를 지킨다.
    popup.emit('focus')
    mocks.contentEvents.emit('focus')
    await settle()
    expect(popup.contents.focus).toHaveBeenCalledOnce()
    expect(mocks.window.webContents.focus).toHaveBeenCalledOnce()
  })

  it('takes a popup off the screen at once even if its page is slow to close', () => {
    const popup = openPopup()
    popup.contents.close.mockImplementation(() => undefined)
    action('closePopup')
    expect(mocks.window.contentView.removeChildView).toHaveBeenLastCalledWith(popup.view)
    expect(lastState().popupOpen).toBe(false)
  })

  it('reloads the popup on screen, not the site that waits for its result', () => {
    const popup = openPopup()
    action('reload')
    popup.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'F5' })
    expect(popup.contents.reload).toHaveBeenCalledTimes(2)
    expect(mocks.content.reload).not.toHaveBeenCalled()
    expect(lastState().popupOpen).toBe(true)
  })

  it('handles launcher shortcuts and blocks zoom inside a popup', () => {
    const popup = openPopup()
    const press = (input: Record<string, unknown>): ReturnType<typeof vi.fn> => {
      const preventDefault = vi.fn()
      popup.emit('before-input-event', { preventDefault }, { type: 'keyDown', ...input })
      return preventDefault
    }
    expect(press({ key: 'a' })).not.toHaveBeenCalled()
    expect(press({ key: '-', control: true })).toHaveBeenCalledOnce()
    expect(press({ key: 'F6' })).toHaveBeenCalledOnce()
    expect(mocks.window.webContents.focus).toHaveBeenCalledOnce()
    expect(press({ key: 'Home', alt: true })).toHaveBeenCalledOnce()
    expect(popup.contents.close).toHaveBeenCalledOnce()
    expect(mocks.content.loadURL).toHaveBeenLastCalledWith(HOME_URL)
  })

  it('closes only the settings when "close window" is pressed over a hidden popup', () => {
    const popup = openPopup()
    action('togglePanel')
    action('closePopup')
    expect(lastState()).toMatchObject({ panelOpen: false, popupOpen: true })
    expect(popup.contents.close).not.toHaveBeenCalled()
  })

  it('closes popups that crashed together with the site', () => {
    const popup = openPopup()
    mocks.contentEvents.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(popup.contents.close).toHaveBeenCalledOnce()
    action('retry')
    expect(lastState()).toMatchObject({ error: null, popupOpen: false })
  })

  // 닫힌 사이트는 다음 차례(setImmediate)에 다시 열린다.
  const closeSite = async (): Promise<void> => {
    mocks.contentEvents.emit('destroyed')
    await new Promise((resolve) => setImmediate(resolve))
  }

  it('reopens the home page under the popups when the site closes itself', async () => {
    const popup = openPopup()
    mocks.contentEvents.emit('render-process-gone', {}, { reason: 'crashed' })
    mocks.content.loadURL.mockClear()
    mocks.content.setWindowOpenHandler.mockClear()

    await closeSite()

    expect(popup.contents.close).toHaveBeenCalledOnce()
    expect(mocks.window.contentView.removeChildView).toHaveBeenCalledWith(mocks.view)
    expect(mocks.window.contentView.addChildView).toHaveBeenLastCalledWith(mocks.view, 0)
    expect(mocks.WebContentsView.mock.calls.at(-1)).toEqual(mocks.WebContentsView.mock.calls[0])
    expect(mocks.content.loadURL).toHaveBeenCalledExactlyOnceWith(HOME_URL)
    expect(mocks.content.setWindowOpenHandler).toHaveBeenCalledOnce()
    expect(lastState()).toMatchObject({ error: null, popupOpen: false })
  })

  it('keeps the reopened site empty while the game is running', async () => {
    const [gameRunning] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!
    gameRunning(true)
    mocks.content.loadURL.mockClear()

    await closeSite()

    expect(mocks.content.loadURL).toHaveBeenCalledExactlyOnceWith('about:blank')
    expect(lastState()).toMatchObject({ resting: true, gameRunning: true })
  })

  it('does not reopen the site after the main window is closed', async () => {
    mocks.window.isDestroyed.mockReturnValue(true)
    const views = mocks.WebContentsView.mock.calls.length
    await closeSite()
    expect(mocks.WebContentsView.mock.calls).toHaveLength(views)
  })

  it('says what to do and keeps settings and quitting usable if the site closes again', async () => {
    const popup = openPopup()
    await closeSite()
    mocks.content.isDestroyed.mockReturnValue(true)
    // 사라진 페이지의 이 함수들을 부르면 Electron이 오류를 던진다.
    const { focus, loadURL, reload, canGoBack } = mocks.content
    const unusable = [focus, loadURL, reload, canGoBack]
    unusable.forEach((method) => method.mockClear())
    await closeSite()
    expect(popup.contents.close).toHaveBeenCalledOnce()
    for (const press of ['back', 'home', 'reload', 'retry', 'openKeyboard']) {
      action(press)
      expect(lastState()).toMatchObject({ error: { kind: 'crash' }, popupOpen: false })
    }
    const [gameRunning] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!
    gameRunning(true)
    gameRunning(false)
    expect(lastState()).toMatchObject({ error: { kind: 'crash' }, resting: false })
    unusable.forEach((method) => expect(method).not.toHaveBeenCalled())

    action('togglePanel')
    expect(lastState().panelOpen).toBe(true)
    action('quit')
    action('confirmQuit')
    expect(mocks.app.quit).toHaveBeenCalledOnce()
  })

  it('does not let a popup page resize the main window', () => {
    const resize = { preventDefault: vi.fn() }
    openPopup().emit('content-bounds-updated', resize)
    expect(resize.preventDefault).toHaveBeenCalledOnce()
  })

  it('closes popups with the main window without touching the destroyed window', () => {
    const popup = openPopup()
    mocks.window.isDestroyed.mockReturnValue(true)
    mocks.windowEvents.emit('closed')
    expect(popup.contents.close).toHaveBeenCalledOnce()
    expect(mocks.window.contentView.removeChildView).not.toHaveBeenCalled()
  })
})

describe('repainting under Proton', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    createWindow()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const paints = (): number => {
    mocks.window.webContents.invalidate.mockClear()
    vi.advanceTimersByTime(5000)
    return mocks.window.webContents.invalidate.mock.calls.length
  }

  it('draws again after launcher changes, input anywhere and window focus, then goes idle', () => {
    action('togglePanel')
    expect(paints()).toBe(3)
    expect(paints()).toBe(0)

    const popup = openPopup()
    paints()
    const press = { type: 'mouseDown' }
    for (const input of [
      (): void => mocks.toolbarEvents.emit('input-event', {}, press),
      (): void => mocks.contentEvents.emit('input-event', {}, press),
      (): void => popup.emit('input-event', {}, press),
      (): void => mocks.windowEvents.emit('focus')
    ]) {
      input()
      expect(paints()).toBe(3)
    }
    mocks.contentEvents.emit('input-event', {}, { type: 'mouseMove' })
    expect(paints()).toBe(0)
  })

  it('also draws now and then under Proton, but not while the game runs or after closing', () => {
    vi.stubEnv('STEAM_COMPAT_DATA_PATH', '/x')
    createWindow()
    vi.unstubAllEnvs()
    vi.advanceTimersByTime(3000)
    expect(paints()).toBe(3)

    const [listener] = vi.mocked(onGameRunningChange).mock.calls.at(-1)!
    listener(true)
    vi.advanceTimersByTime(3000)
    expect(paints()).toBe(0)
    listener(false)
    vi.advanceTimersByTime(3000)
    expect(paints()).toBeGreaterThan(0)

    mocks.windowEvents.emit('closed')
    expect(paints()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never draws on a closed window', () => {
    action('togglePanel')
    mocks.window.isDestroyed.mockReturnValue(true)
    mocks.windowEvents.emit('closed')
    expect(paints()).toBe(0)
  })
})

describe('Steam keyboard', () => {
  const KEYBOARD_URL = 'steam://open/keyboard'
  const KEYBOARD_CLOSE_URL = 'steam://close/keyboard'
  let textFocus: (event: unknown) => void

  const focusFrom = (url: string): void => textFocus({ senderFrame: { url } })

  beforeEach(() => {
    vi.stubEnv('STEAM_COMPAT_DATA_PATH', '/home/deck/.local/share/Steam/steamapps/compatdata/999')
    vi.stubEnv('XDG_CURRENT_DESKTOP', 'gamescope')
    createWindow()
    action('setKeyboardType', 'steam')
    textFocus = siteIpc('launcher:text-focus')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('opens the Steam keyboard when a Kakao login field gets focus', () => {
    focusFrom('https://accounts.kakao.com/login')
    expect(mocks.shell.openExternal).toHaveBeenCalledExactlyOnceWith(KEYBOARD_URL)
  })

  it('ignores focus reports from pages outside the Kakao domains or without a frame', () => {
    focusFrom('https://evil.example/?x=kakao.com')
    focusFrom('http://accounts.kakao.com/login')
    textFocus({})
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
  })

  it('stays quiet in desktop mode and on a plain Windows PC', () => {
    vi.stubEnv('XDG_CURRENT_DESKTOP', 'KDE')
    focusFrom('https://accounts.kakao.com/login')
    vi.stubEnv('XDG_CURRENT_DESKTOP', '')
    vi.stubEnv('STEAM_COMPAT_DATA_PATH', '')
    focusFrom('https://accounts.kakao.com/login')
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
  })

  it('can be turned off and back on, and the choice is saved', () => {
    action('setAutoKeyboard', false)
    expect(lastState().autoKeyboard).toBe(false)
    expect(updateSettings).toHaveBeenCalledWith({ autoKeyboard: false })
    focusFrom('https://accounts.kakao.com/login')
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
    action('setAutoKeyboard', true)
    focusFrom('https://accounts.kakao.com/login')
    expect(mocks.shell.openExternal).toHaveBeenCalledOnce()
    action('setAutoKeyboard', 'yes')
    expect(lastState().autoKeyboard).toBe(true)
  })

  it('opens the keyboard from the toolbar button even when automatic opening is off', () => {
    action('setAutoKeyboard', false)
    action('openKeyboard')
    action('openKeyboard')
    expect(mocks.shell.openExternal).toHaveBeenCalledTimes(2)
    expect(mocks.shell.openExternal).toHaveBeenCalledWith(KEYBOARD_URL)
  })

  it('returns focus to the page being typed in, but not behind the settings', () => {
    action('openKeyboard')
    expect(mocks.content.focus).toHaveBeenCalledOnce()

    const popup = openPopup()
    popup.contents.focus.mockClear()
    action('openKeyboard')
    expect(popup.contents.focus).toHaveBeenCalledOnce()
    expect(mocks.content.focus).toHaveBeenCalledOnce()

    action('togglePanel')
    action('openKeyboard')
    expect(popup.contents.focus).toHaveBeenCalledOnce()
    expect(mocks.shell.openExternal).toHaveBeenCalledTimes(3)
  })

  it('closes after the text is done or when the last popup closes', () => {
    vi.useFakeTimers()
    const login = { senderFrame: { url: 'https://accounts.kakao.com/login' } }
    const popup = openPopup()
    popup.ipc('launcher:text-focus', login)
    popup.ipc('launcher:text-done')
    vi.runAllTimers()
    popup.ipc('launcher:text-focus', login)
    popup.contents.close()
    vi.runAllTimers()
    focusFrom('https://accounts.kakao.com/login')
    siteIpc('launcher:text-done')({})
    vi.runAllTimers()
    expect(mocks.shell.openExternal.mock.calls.flat()).toEqual([
      KEYBOARD_URL,
      KEYBOARD_CLOSE_URL,
      KEYBOARD_URL,
      KEYBOARD_CLOSE_URL,
      KEYBOARD_URL,
      KEYBOARD_CLOSE_URL
    ])
  })

  it('stays open when Enter moves on to the next field', () => {
    vi.useFakeTimers()
    focusFrom('https://accounts.kakao.com/login')
    siteIpc('launcher:text-done')({})
    focusFrom('https://accounts.kakao.com/login')
    vi.runAllTimers()
    expect(mocks.shell.openExternal.mock.calls).toEqual([[KEYBOARD_URL]])
  })

  it('stays open on the next field when automatic opening is off', () => {
    vi.useFakeTimers()
    action('setAutoKeyboard', false)
    action('openKeyboard')
    siteIpc('launcher:text-done')({})
    focusFrom('https://accounts.kakao.com/login')
    vi.runAllTimers()
    expect(mocks.shell.openExternal.mock.calls).toEqual([[KEYBOARD_URL]])
  })

  it('closes on Enter in windows and frames without the page script', () => {
    vi.useFakeTimers()
    const enter = { type: 'keyDown', key: 'Enter', isComposing: false }
    const closesOn = (popup: FakePopup, input: object): boolean => {
      mocks.shell.openExternal.mockClear()
      action('openKeyboard')
      popup.emit('before-input-event', { preventDefault: vi.fn() }, input)
      vi.runAllTimers()
      return mocks.shell.openExternal.mock.calls.length === 2
    }
    const login = openPopup()
    expect(closesOn(login, enter)).toBe(false)
    login.contents.focusedFrame = { parent: null }
    expect(closesOn(login, enter)).toBe(false)
    login.contents.focusedFrame = { parent: {} }
    expect(closesOn(login, enter)).toBe(true)

    const verify = openPopup('https://identity.example/verify', login.openHandler)
    expect(closesOn(verify, { ...enter, isComposing: true })).toBe(false)
    expect(closesOn(verify, { ...enter, key: 'a' })).toBe(false)
    expect(closesOn(verify, enter)).toBe(true)
  })

  it('closes with "close window" even if another popup is left', () => {
    vi.useFakeTimers()
    const login = openPopup()
    openPopup('https://identity.example/verify', login.openHandler)
    action('openKeyboard')
    action('closePopup')
    vi.runAllTimers()
    expect(lastState().popupOpen).toBe(true)
    expect(mocks.shell.openExternal).toHaveBeenLastCalledWith(KEYBOARD_CLOSE_URL)
  })

  it('is left alone when the page is tapped elsewhere or moves on', () => {
    vi.useFakeTimers()
    const popup = openPopup()
    popup.ipc('launcher:text-focus', { senderFrame: { url: 'https://accounts.kakao.com/login' } })
    popup.ipc('launcher:text-leave')
    popup.emit('did-navigate')
    mocks.contentEvents.emit('did-navigate')
    siteIpc('launcher:text-leave')({})
    vi.runAllTimers()
    expect(mocks.shell.openExternal.mock.calls).toEqual([[KEYBOARD_URL]])
  })

  it('closes with the settings, quit, Back and Home, but not a keyboard it did not open', () => {
    vi.useFakeTimers()
    for (const leave of ['togglePanel', 'quit', 'back', 'home']) {
      action(leave)
      vi.runAllTimers()
    }
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
    for (const [leave, uncover] of [
      ['togglePanel', 'togglePanel'],
      ['quit', 'cancelQuit'],
      ['back'],
      ['home']
    ]) {
      focusFrom('https://accounts.kakao.com/login')
      action(leave)
      vi.runAllTimers()
      expect(mocks.shell.openExternal).toHaveBeenLastCalledWith(KEYBOARD_CLOSE_URL)
      if (uncover) action(uncover)
    }
    expect(mocks.shell.openExternal).toHaveBeenCalledTimes(8)
  })
})

describe('launcher keyboard', () => {
  const LOGIN = { senderFrame: { url: 'https://accounts.kakao.com/login' } }
  const isOpen = (): boolean => lastState().keyboardOpen
  const type = (key: unknown): void => mocks.ipcHandlers.get('launcher:key')!({}, key)
  const siteHeight = (): number =>
    (mocks.view.setBounds.mock.calls.at(-1)![0] as { height: number }).height
  const FULL = 800 - TOOLBAR_HEIGHT
  // Proton에서는 다시 그리기가 계속 반복되므로 모든 타이머가 끝나기를 기다릴 수 없다.
  const settle = (): void => void vi.advanceTimersByTime(3000)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('STEAM_COMPAT_DATA_PATH', '/home/deck/.local/share/Steam/steamapps/compatdata/999')
    vi.stubEnv('XDG_CURRENT_DESKTOP', 'gamescope')
    createWindow()
    action('focusToolbar')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('is the default: a login field opens it, makes room for it and never asks Steam', () => {
    expect(isOpen()).toBe(false)
    expect(siteHeight()).toBe(FULL)
    siteIpc('launcher:text-focus')(LOGIN)
    expect(isOpen()).toBe(true)
    expect(siteHeight()).toBe(FULL - KEYBOARD_HEIGHT)
    const popup = openPopup()
    expect(popup.view.setBounds.mock.calls[0][0]).toMatchObject({ height: FULL - KEYBOARD_HEIGHT })
    popup.ipc('launcher:text-done')
    settle()
    expect(isOpen()).toBe(false)
    expect(siteHeight()).toBe(FULL)
    expect(popup.view.setBounds.mock.calls.at(-1)![0]).toMatchObject({ height: FULL })
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
  })

  it('follows the automatic opening rules of the Steam keyboard', () => {
    siteIpc('launcher:text-focus')({ senderFrame: { url: 'https://evil.example/' } })
    vi.stubEnv('XDG_CURRENT_DESKTOP', 'KDE')
    siteIpc('launcher:text-focus')(LOGIN)
    vi.stubEnv('XDG_CURRENT_DESKTOP', 'gamescope')
    action('setAutoKeyboard', false)
    siteIpc('launcher:text-focus')(LOGIN)
    expect(isOpen()).toBe(false)
  })

  it('stays open on the next field and closes when typing ends elsewhere', () => {
    const popup = openPopup()
    popup.ipc('launcher:text-focus', LOGIN)
    popup.ipc('launcher:text-done')
    popup.ipc('launcher:text-focus', LOGIN)
    settle()
    expect(isOpen()).toBe(true)

    popup.ipc('launcher:text-leave')
    popup.ipc('launcher:text-focus', LOGIN)
    settle()
    expect(isOpen()).toBe(true)

    // Enter로 새 페이지가 뜨고, 그 페이지가 바로 다음 칸을 고른다.
    popup.ipc('launcher:text-done')
    vi.advanceTimersByTime(100)
    popup.emit('did-navigate')
    vi.advanceTimersByTime(100)
    popup.ipc('launcher:text-focus', LOGIN)
    settle()
    expect(isOpen()).toBe(true)

    popup.ipc('launcher:text-leave')
    settle()
    expect(isOpen()).toBe(false)
  })

  it('listens only to the page on screen', () => {
    const login = openPopup()
    const verify = openPopup('https://identity.example/verify', login.openHandler)
    login.ipc('launcher:text-focus', LOGIN)
    siteIpc('launcher:text-focus')(LOGIN)
    settle()
    expect(isOpen()).toBe(false)
    action('openKeyboard')
    login.ipc('launcher:text-done')
    siteIpc('launcher:text-done')({})
    settle()
    expect(isOpen()).toBe(true)

    verify.contents.close()
    settle()
    action('togglePanel')
    login.ipc('launcher:text-focus', LOGIN)
    action('setKeyboardType', 'steam')
    login.ipc('launcher:text-focus', LOGIN)
    settle()
    expect(isOpen()).toBe(false)
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
  })

  // 창이나 설정을 닫으면 뒤에 있던 페이지에서 쓰던 칸이 포커스를 되찾는다. 누른 것이 아니다.
  it('closes at once when leaving, and an old field does not bring it back', () => {
    const login = openPopup()
    const returnFocus = (): void => {
      login.ipc('launcher:text-focus', LOGIN, true)
      settle()
    }
    login.ipc('launcher:text-focus', LOGIN)
    openPopup('https://identity.example/verify', login.openHandler)
    action('closePopup')
    expect(isOpen()).toBe(false)
    returnFocus()
    expect(isOpen()).toBe(false)

    for (const [cover, uncover] of [
      ['togglePanel', 'togglePanel'],
      ['quit', 'cancelQuit']
    ]) {
      login.ipc('launcher:text-focus', LOGIN)
      expect(isOpen()).toBe(true)
      action(cover)
      action(uncover)
      returnFocus()
      expect(isOpen()).toBe(false)
    }

    login.ipc('launcher:text-focus', LOGIN)
    action('home')
    expect(isOpen()).toBe(false)
  })

  it('opens for a new field after the user closed it on an old one', () => {
    const popup = openPopup()
    popup.ipc('launcher:text-focus', LOGIN)
    action('openKeyboard')
    action('home')
    openPopup().ipc('launcher:text-focus', LOGIN, false)
    expect(isOpen()).toBe(true)
  })

  it('closes when the visible page moves on, but not when a page behind it does', () => {
    const popup = openPopup()
    popup.ipc('launcher:text-focus', LOGIN)
    mocks.contentEvents.emit('did-navigate')
    settle()
    expect(isOpen()).toBe(true)
    popup.emit('did-navigate')
    settle()
    expect(isOpen()).toBe(false)

    popup.ipc('launcher:text-focus', LOGIN)
    popup.contents.close()
    settle()
    expect(isOpen()).toBe(false)
  })

  it('follows the same rules on the main site page', () => {
    const focus = (): void => siteIpc('launcher:text-focus')(LOGIN)
    focus()
    siteIpc('launcher:text-leave')({})
    settle()
    expect(isOpen()).toBe(false)
    focus()
    mocks.contentEvents.emit('did-navigate')
    settle()
    expect(isOpen()).toBe(false)
    mocks.contentEvents.emit('input-event', {}, { type: 'mouseDown' })
    focus()
    settle()
    expect(isOpen()).toBe(false)
    mocks.contentEvents.emit('input-event', {}, { type: 'mouseUp' })
    settle()
    expect(isOpen()).toBe(true)
  })

  it('closes even when a drop-down or a drag swallowed the end of the press', () => {
    const popup = openPopup()
    popup.ipc('launcher:text-focus', LOGIN)
    popup.emit('input-event', {}, { type: 'mouseDown' })
    popup.ipc('launcher:text-leave')
    settle()
    expect(isOpen()).toBe(false)

    popup.ipc('launcher:text-focus', LOGIN)
    settle()
    popup.emit('input-event', {}, { type: 'mouseDown' })
    mocks.toolbarEvents.emit('input-event', {}, { type: 'mouseDown' })
    action('closePopup')
    settle()
    expect(isOpen()).toBe(false)
  })

  it('stays closed when the user closed it and then taps something else', () => {
    const popup = openPopup()
    const opened = (): boolean =>
      mocks.window.webContents.send.mock.calls.some(([, state]) => state.keyboardOpen)
    // 상태는 같은 객체를 계속 고쳐 쓰므로 보낼 때의 값을 복사해 둔다.
    mocks.window.webContents.send.mockImplementation((_channel, state) => {
      mocks.window.webContents.send.mock.calls.at(-1)![1] = { ...state }
    })
    for (const close of ['openKeyboard', 'back']) {
      popup.ipc('launcher:text-focus', LOGIN)
      settle()
      action(close)
      mocks.window.webContents.send.mockClear()
      popup.emit('input-event', {}, { type: 'mouseDown' })
      popup.ipc('launcher:text-focus', LOGIN, true)
      popup.emit('input-event', {}, { type: 'mouseUp' })
      settle()
      expect(opened()).toBe(false)
    }
    // 그 칸을 직접 누르면 다시 열린다.
    popup.ipc('launcher:text-focus', LOGIN, false)
    expect(isOpen()).toBe(true)
    mocks.window.webContents.send.mockReset()
  })

  it('forgets a pending opening when the same press ends outside a field', () => {
    const popup = openPopup()
    popup.emit('input-event', {}, { type: 'mouseDown' })
    popup.ipc('launcher:text-focus', LOGIN)
    popup.emit('input-event', {}, { type: 'mouseUp' })
    popup.ipc('launcher:text-leave')
    vi.advanceTimersByTime(100)
    expect(isOpen()).toBe(false)
    settle()
    expect(isOpen()).toBe(false)
  })

  it('does not resize the page while it is being pressed', () => {
    const popup = openPopup()
    popup.emit('input-event', {}, { type: 'mouseDown' })
    popup.ipc('launcher:text-focus', LOGIN)
    settle()
    expect(isOpen()).toBe(false)
    popup.emit('input-event', {}, { type: 'mouseUp' })
    settle()
    expect(isOpen()).toBe(true)

    popup.ipc('launcher:text-leave')
    popup.emit('input-event', {}, { type: 'mouseDown' })
    settle()
    expect(isOpen()).toBe(true)
    popup.emit('input-event', {}, { type: 'mouseUp' })
    settle()
    expect(isOpen()).toBe(false)
  })

  it('opens from the toolbar button even if a page press never ended', () => {
    mocks.contentEvents.emit('input-event', {}, { type: 'mouseDown' })
    action('openKeyboard')
    expect(isOpen()).toBe(true)
  })

  it('opens and closes from the toolbar button, returning focus only when it opens', () => {
    vi.stubEnv('STEAM_COMPAT_DATA_PATH', '')
    mocks.content.focus.mockClear()
    action('openKeyboard')
    expect(isOpen()).toBe(true)
    expect(mocks.content.focus).toHaveBeenCalledOnce()
    action('openKeyboard')
    expect(isOpen()).toBe(false)
    expect(mocks.content.focus).toHaveBeenCalledOnce()
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
  })

  it('closes first when going back and leaves the page alone', () => {
    const popup = openPopup()
    popup.ipc('launcher:text-focus', LOGIN)
    action('back')
    expect(isOpen()).toBe(false)
    expect(popup.contents.close).not.toHaveBeenCalled()
    action('back')
    expect(popup.contents.close).toHaveBeenCalledOnce()
  })

  it('goes away behind the settings, quit check, errors and a running game', () => {
    const press =
      (name: string): (() => void) =>
      (): void =>
        action(name)
    const game =
      (running: boolean): (() => void) =>
      (): void =>
        vi.mocked(onGameRunningChange).mock.calls.at(-1)![0](running)
    const failLoad = (): void =>
      mocks.contentEvents.emit('did-fail-load', {}, -105, 'offline', HOME_URL, true)
    const covers: Array<[() => void, () => void]> = [
      [press('togglePanel'), press('togglePanel')],
      [press('quit'), press('cancelQuit')],
      [failLoad, press('retry')],
      [game(true), game(false)]
    ]
    for (const [cover, uncover] of covers) {
      siteIpc('launcher:text-focus')(LOGIN)
      expect(isOpen()).toBe(true)
      cover()
      expect(isOpen()).toBe(false)
      expect(siteHeight()).toBe(FULL)
      action('openKeyboard')
      expect(isOpen()).toBe(false)
      uncover()
      expect(isOpen()).toBe(false)
    }
  })

  it('types into the visible page only while it is open', () => {
    const popup = openPopup()
    type('a')
    expect(popup.contents.sendInputEvent).not.toHaveBeenCalled()
    popup.ipc('launcher:text-focus', LOGIN)
    popup.contents.focus.mockClear()
    type('a')
    type('A')
    type('Backspace')
    expect(popup.contents.sendInputEvent.mock.calls.flat()).toEqual([
      { type: 'keyDown', keyCode: 'a', modifiers: [] },
      { type: 'char', keyCode: 'a', modifiers: [] },
      { type: 'keyUp', keyCode: 'a', modifiers: [] },
      { type: 'keyDown', keyCode: 'A', modifiers: ['shift'] },
      { type: 'char', keyCode: 'A', modifiers: ['shift'] },
      { type: 'keyUp', keyCode: 'A', modifiers: ['shift'] },
      { type: 'keyDown', keyCode: 'Backspace' },
      { type: 'keyUp', keyCode: 'Backspace' }
    ])
    // 글자를 넣을 때마다 포커스를 옮기지 않는다. 다음 칸으로 넘어갈 수 있는 Enter에서만 돌려준다.
    expect(popup.contents.focus).not.toHaveBeenCalled()
    popup.contents.sendInputEvent.mockClear()
    type('Enter')
    expect(popup.contents.focus).toHaveBeenCalledOnce()
    expect(popup.contents.sendInputEvent.mock.calls.flat()).toEqual([
      { type: 'keyDown', keyCode: 'Return' },
      { type: 'char', keyCode: '\r' },
      { type: 'keyUp', keyCode: 'Return' }
    ])
    expect(mocks.content.sendInputEvent).not.toHaveBeenCalled()

    popup.contents.sendInputEvent.mockClear()
    for (const bad of [
      '가',
      'ab',
      '',
      'Escape',
      'Tab',
      'F5',
      'a\n',
      '\n',
      7,
      null,
      undefined,
      {}
    ]) {
      type(bad)
    }
    expect(popup.contents.sendInputEvent).not.toHaveBeenCalled()
  })

  it('types into a frame of another site through its own process, in order', async () => {
    const popup = openPopup()
    action('openKeyboard')
    const { contents } = popup
    contents.focusedFrame = { parent: {}, processId: 1 }
    type('a')
    expect(contents.sendInputEvent).toHaveBeenCalledTimes(3)
    expect(contents.debugger.attach).not.toHaveBeenCalled()

    contents.sendInputEvent.mockClear()
    contents.focusedFrame = { parent: {}, processId: 2 }
    for (const key of ['b', '!', 'Backspace', 'Enter']) type(key)
    await vi.advanceTimersByTimeAsync(0)
    // 바깥 페이지에는 아무것도 보내지 않는다.
    expect(contents.sendInputEvent).not.toHaveBeenCalled()
    expect(
      contents.debugger.sendCommand.mock.calls.map(([command, event]) => [
        command,
        event.type,
        event.key,
        event.text,
        event.windowsVirtualKeyCode,
        event.modifiers
      ])
    ).toEqual(
      [
        ['keyDown', 'b', 'b', 66, 0],
        ['keyUp', 'b', undefined, 66, 0],
        ['keyDown', '!', '!', 0, 8],
        ['keyUp', '!', undefined, 0, 8],
        ['rawKeyDown', 'Backspace', undefined, 8, 0],
        ['keyUp', 'Backspace', undefined, 8, 0],
        ['keyDown', 'Enter', '\r', 13, 0],
        ['keyUp', 'Enter', undefined, 13, 0]
      ].map((event) => ['Input.dispatchKeyEvent', ...event])
    )
    expect(contents.debugger.detach).toHaveBeenCalledTimes(4)
    settle()
    expect(isOpen()).toBe(false)
  })

  it('keeps typing after one key could not reach the frame', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { contents } = openPopup()
    action('openKeyboard')
    contents.focusedFrame = { parent: {}, processId: 2 }
    contents.debugger.sendCommand.mockRejectedValueOnce(new Error('frame gone'))
    type('q')
    type('w')
    await vi.advanceTimersByTimeAsync(0)
    expect(contents.debugger.sendCommand).toHaveBeenLastCalledWith(
      'Input.dispatchKeyEvent',
      expect.objectContaining({ type: 'keyUp', key: 'w' })
    )
    expect(contents.debugger.detach).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls).toEqual([['Unable to type into the embedded page']])
    warn.mockRestore()
  })

  it('never writes typed keys to the log or the settings', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined)
    )
    // Electron은 보낸 글자를 이 이벤트들로 런처에 되돌려 준다. 여기서 기록해도 잡아낸다.
    mocks.content.sendInputEvent.mockImplementation(({ type: name, keyCode }) => {
      mocks.contentEvents.emit(
        'before-input-event',
        { preventDefault: vi.fn() },
        {
          type: name,
          key: keyCode
        }
      )
      mocks.contentEvents.emit('input-event', {}, { type: name, keyCode })
    })
    siteIpc('launcher:text-focus')(LOGIN)
    vi.mocked(updateSettings).mockClear()
    mocks.window.webContents.send.mockClear()
    for (let i = 0; i < 9; i++) type('Z')
    // 다른 회사 페이지를 담은 iframe으로 가는 길도 본다.
    const { contents } = openPopup()
    contents.focusedFrame = { parent: {}, processId: 2 }
    for (let i = 0; i < 9; i++) type('Z')
    await vi.advanceTimersByTimeAsync(3000)
    expect(mocks.content.sendInputEvent).toHaveBeenCalledTimes(27)
    expect(contents.debugger.sendCommand).toHaveBeenCalledTimes(18)
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    expect(updateSettings).not.toHaveBeenCalled()
    expect(mocks.window.webContents.send).toHaveBeenCalled()
    const shared = [
      mocks.window.webContents.send.mock.calls,
      mocks.ipcHandlers.get('launcher:get-state')!({})
    ]
    expect(JSON.stringify(shared)).not.toMatch(/Z/)
    mocks.content.sendInputEvent.mockReset()
    spies.forEach((spy) => spy.mockRestore())
  })

  it('uses the saved keyboard choice after a restart', () => {
    vi.mocked(loadSettings).mockReturnValueOnce({ ...DEFAULT_SETTINGS, keyboardType: 'steam' })
    mocks.content.ipc.on.mockClear()
    createWindow()
    siteIpc('launcher:text-focus')(LOGIN)
    expect(mocks.shell.openExternal).toHaveBeenCalledWith('steam://open/keyboard')
  })

  it('can be swapped for the Steam keyboard, and the choice is saved', () => {
    action('setKeyboardType', 'steam')
    expect(updateSettings).toHaveBeenCalledWith({ keyboardType: 'steam' })
    siteIpc('launcher:text-focus')(LOGIN)
    expect(isOpen()).toBe(false)
    expect(mocks.shell.openExternal).toHaveBeenCalledWith('steam://open/keyboard')
    action('setKeyboardType', 'other')
    expect(lastState().keyboardType).toBe('steam')
  })
})

describe('saved login', () => {
  const flush = mocks.content.session.cookies.flushStore

  it('is written to disk as soon as the login window closes or the site moves on', () => {
    createWindow()
    const login = openPopup()
    const verify = openPopup('https://identity.example/verify', login.openHandler)
    login.contents.close()
    expect(flush).not.toHaveBeenCalled()
    verify.contents.close()
    expect(flush).toHaveBeenCalledOnce()
    mocks.contentEvents.emit('did-navigate')
    expect(flush).toHaveBeenCalledTimes(2)
  })
})

describe('update status', () => {
  let ready: Promise<void>
  let resolveReady: () => void

  const emit = (event: string, ...args: unknown[]): void => {
    const [, handler] = mocks.updater.on.mock.calls.find(([name]) => name === event)! as [
      string,
      (...values: unknown[]) => void
    ]
    handler(...args)
  }

  beforeEach(async () => {
    ready = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    mocks.app.whenReady.mockReturnValue(ready)
    initializeApp(createUpdaterHandlers(mocks.log))
    resolveReady()
    await ready
  })

  it('starts idle with the current version and follows the updater events', () => {
    const initial = mocks.ipcHandlers.get('launcher:get-state')!({}) as unknown as LauncherState
    expect(initial).toMatchObject({ appVersion: '0.1.14', update: { phase: 'idle' } })

    emit('checking-for-update')
    expect(lastState().update).toEqual({ phase: 'checking', version: undefined })
    emit('update-available', { version: '0.2.0' })
    expect(lastState().update).toMatchObject({ phase: 'available', version: '0.2.0' })
    emit('download-progress', { percent: 41.6 })
    expect(lastState().update).toMatchObject({
      phase: 'downloading',
      percent: 42,
      version: '0.2.0'
    })
    emit('update-downloaded', { version: '0.2.0' })
    expect(lastState().update).toMatchObject({ phase: 'ready', version: '0.2.0', lastOk: true })
    expect(lastState().update.checkedAt).toBeTypeOf('number')
    expect(lastState().updateReady).toBe(true)
  })

  it('reports the latest version and a failed check', () => {
    emit('update-not-available')
    expect(lastState().update.phase).toBe('latest')
    emit('error', new Error('offline'))
    expect(lastState().update.phase).toBe('error')
    expect(lastState().updateReady).toBe(false)
  })

  it('checks on demand, but not while a check or download is in flight or an update is ready', () => {
    mocks.windowEvents.emit('ready-to-show')
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1)

    emit('update-not-available')
    action('checkUpdate')
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2)

    emit('checking-for-update')
    action('checkUpdate')
    emit('download-progress', { percent: 10 })
    action('checkUpdate')
    emit('update-downloaded', { version: '0.2.0' })
    action('checkUpdate')
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2)

    emit('error', new Error('offline'))
    action('checkUpdate')
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('shows updates as off and ignores the check when no updater exists', () => {
    createWindow()
    const state = mocks.ipcHandlers.get('launcher:get-state')!({}) as unknown as LauncherState
    expect(state.update.phase).toBe('off')
    const before = mocks.updater.checkForUpdates.mock.calls.length
    action('checkUpdate')
    expect(mocks.updater.checkForUpdates.mock.calls.length).toBe(before)
  })
})
