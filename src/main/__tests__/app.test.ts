import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeApp, createWindow, TOOLBAR_HEIGHT, type LauncherState } from '../app'
import { createUpdaterHandlers } from '../updater'
import { onGameRunningChange, poe2Launch } from '../poe2launch'
import { updateSettings } from '../settings'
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

type OpenHandler = (details: { url: string }) => {
  action: string
  outlivesOpener?: boolean
  createWindow?: (options: Record<string, unknown>) => unknown
  overrideBrowserWindowOptions?: { webPreferences?: Record<string, unknown> }
}

interface FakePopup {
  contents: Record<
    'on' | 'once' | 'close' | 'focus' | 'reload' | 'isDestroyed' | 'setWindowOpenHandler',
    ReturnType<typeof vi.fn>
  >
  view: Record<string, ReturnType<typeof vi.fn>>
  viewOptions: { webContents: unknown; webPreferences: unknown }
  emit: (event: string, ...args: unknown[]) => void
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
  const run = (list: Array<[string, Handler]>, name: string, args: unknown[]): void =>
    list.filter(([event]) => event === name).forEach(([, listener]) => listener(...args))
  let destroyed = false
  const listen = vi.fn((event: string, listener: Handler) => listeners.push([event, listener]))
  const contents: FakePopup['contents'] = {
    on: listen,
    once: listen,
    isDestroyed: vi.fn(() => destroyed),
    close: vi.fn(() => {
      destroyed = true
      run(listeners, 'destroyed', [])
    }),
    focus: vi.fn(),
    reload: vi.fn(),
    setWindowOpenHandler: vi.fn()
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
    gamepad('quit')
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

  it('does not expose a preload script to the site, login or identity pages', () => {
    const [site] = mocks.WebContentsView.mock.calls[0] as unknown as [{ webPreferences: unknown }]
    const login = openPopup()
    const verify = openPopup('https://identity.example/verify', login.openHandler)
    for (const { webPreferences } of [site, login.viewOptions, verify.viewOptions]) {
      expect(webPreferences).toMatchObject({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      })
      expect(webPreferences).not.toHaveProperty('preload')
    }
  })

  it('opens inside the main window below the toolbar', () => {
    const popup = openPopup()
    expect(mocks.BrowserWindow).toHaveBeenCalledOnce()
    expect(mocks.window.contentView.addChildView).toHaveBeenLastCalledWith(popup.view)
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
    for (const press of ['back', 'home', 'reload', 'retry']) {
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
