import { app, BrowserWindow, Menu, WebContentsView, dialog, nativeTheme } from 'electron'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { isLaunchUrl } from './launchUrl'
import { createPopupStack } from './popups'
import { IDLE_REPAINT_MS, createRepainter, isSteamProton } from './repaint'
import {
  onGameRunningChange,
  poe2Launch,
  type ChooseInstall,
  type InstallChoice
} from './poe2launch'
import type { InstallPromptRow } from '../preload/index.d'
import type { UpdaterHandlers, UpdateStatus } from './updater'
import { loadSettings, updateSettings, type PreferredClient, type Settings } from './settings'
import {
  HOME_URL,
  ZOOM_FACTOR,
  blockHttp,
  clearBackHistory,
  goBackOrHome,
  isKakaoGamesUrl,
  isPlainHttp,
  isReportableLoadFailure,
  isZoomShortcut,
  shortcutFor,
  type NavigationAction
} from './navigation'

export const TOOLBAR_HEIGHT = 48
const TOOLBAR_PRELOAD = '../preload/toolbar.cjs'
// 사이트를 다시 연 뒤 이 시간 안에 또 닫히면 더 열지 않는다.
const REOPEN_LIMIT_MS = 10_000

export interface LauncherState {
  preferredClient: PreferredClient
  panelOpen: boolean
  error: { kind: 'load' | 'crash'; description: string } | null
  updateReady: boolean
  updateAvailable: boolean
  appVersion: string
  update: UpdateStatus
  popupOpen: boolean
  resting: boolean
  gameRunning: boolean
  quitPrompt: 'confirm' | 'blocked' | null
  installPrompt: InstallPromptRow[] | null
}

export type ToolbarAction =
  | NavigationAction
  | 'retry'
  | 'togglePanel'
  | 'setPreferredClient'
  | 'installUpdate'
  | 'checkUpdate'
  | 'closePopup'
  | 'quit'
  | 'confirmQuit'
  | 'cancelQuit'
  | 'selectInstall'

const QUIT_ACTIONS: readonly ToolbarAction[] = ['quit', 'confirmQuit', 'cancelQuit']

const TOOLBAR_ACTIONS: readonly ToolbarAction[] = [
  'back',
  'home',
  'reload',
  'focusToolbar',
  'retry',
  'togglePanel',
  'setPreferredClient',
  'installUpdate',
  'checkUpdate',
  'closePopup',
  'selectInstall',
  ...QUIT_ACTIONS
]

const PREFERRED_CLIENTS: readonly PreferredClient[] = ['kakao', 'global', 'ask']

// 공식 사이트를 옮기거나 다시 여는 조작
const SITE_ACTIONS: readonly ToolbarAction[] = ['back', 'home', 'reload', 'retry']

const GAMEPAD_ACTIONS: readonly ToolbarAction[] = [
  'back',
  'home',
  'reload',
  'focusToolbar',
  'selectInstall'
]

export interface WindowOptions {
  updater?: UpdaterHandlers
  isLaunchBusy?: () => boolean
  updateStatus?: UpdateStatus
}

export interface WindowController {
  window: BrowserWindow
  setUpdateStatus: (patch: UpdateStatus) => void
}

function saveSettings(patch: Partial<Omit<Settings, 'schemaVersion'>>): void {
  try {
    updateSettings(patch)
  } catch (error) {
    console.warn('Unable to save settings:', error)
  }
}

// 원격 페이지(사이트, 로그인, 본인 확인)를 여는 설정. preload를 붙이지 않는다.
// 붙이면 페이지의 모든 스크립트가 런처의 환경변수와 IPC에 접근할 수 있다.
// 사이트, 팝업, 팝업이 여는 창의 sandbox 값은 모두 같아야 한다. 다르면 Electron이 두 창의 연결(opener)을
// 끊어서, 본인 확인 창이 결과를 로그인 창에 돌려주지 못한다.
const REMOTE_PREFERENCES: Electron.WebPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false
}

// 게임 실행은 메인 화면의 카카오게임즈 페이지가 직접 요청한 것만 받는다.
// 페이지 안의 프레임과 팝업은 주소를 바꾸는 순간에 요청하면 이동할 곳의 주소로 보일 수 있어 받지 않는다.
function isLaunchAllowed(
  contents: Electron.WebContents,
  initiator: Electron.WebFrameMain | null | undefined
): boolean {
  return initiator === contents.mainFrame && isKakaoGamesUrl(contents.getURL())
}

export function createWindow(options: WindowOptions = {}): WindowController {
  // Proton이 어두운 시스템 테마를 알려주면 카카오 로그인 페이지의 다크 스타일이 일부만 적용돼
  // 저장된 계정 이름이 배경과 같은 색으로 보일 수 있다. 사이트는 항상 밝은 테마로 보여 준다.
  nativeTheme.themeSource = 'light'
  const settings = loadSettings()
  const state: LauncherState = {
    preferredClient: settings.preferredClient,
    panelOpen: false,
    error: null,
    updateReady: options.updateStatus?.phase === 'ready',
    updateAvailable: options.updater !== undefined,
    appVersion: app.getVersion(),
    update: options.updateStatus ?? { phase: options.updater ? 'idle' : 'off' },
    popupOpen: false,
    resting: false,
    gameRunning: false,
    quitPrompt: null,
    installPrompt: null
  }
  let pendingInstall: {
    choices: Map<string, InstallChoice>
    resolve: (choice: InstallChoice) => void
  } | null = null
  let retryUrl: string | null = null

  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0d0d10',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, TOOLBAR_PRELOAD),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  const createSiteView = (): WebContentsView =>
    new WebContentsView({ webPreferences: { ...REMOTE_PREFERENCES, zoomFactor: ZOOM_FACTOR } })
  // 사이트가 스스로 닫히면 새로 만들어 바꾼다(reopenSite).
  let content = createSiteView()
  let web = content.webContents
  const { cookies } = web.session
  // 쿠키는 평소 조금 뒤에 저장된다. 로그인 직후에 덱이 꺼져도 다시 로그인하지 않게 바로 저장한다.
  const saveLogin = (): void => {
    cookies.flushStore().catch((error) => console.warn('Unable to save cookies:', error))
  }
  mainWindow.contentView.addChildView(content)

  const repaint = (): void => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.invalidate()
  }
  const repainter = createRepainter(repaint)
  const idleRepaint = isSteamProton(process.env)
    ? setInterval(() => {
        if (!state.gameRunning) repaint()
      }, IDLE_REPAINT_MS)
    : undefined
  // 누르기, 글자 입력, 십자키 이동도 화면을 바꾼다. 포인터가 움직이기만 할 때는 제외한다.
  const onActivity = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (!input.type.endsWith('Move')) repainter.request()
  }
  const siteArea = (): Electron.Rectangle => {
    const { width, height } = mainWindow.getContentBounds()
    return { x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT) }
  }

  // 설정창, 종료 확인 같은 런처 화면이 떠 있지 않아 사이트와 팝업이 보이는 상태인지
  const siteVisible = (): boolean =>
    !state.panelOpen &&
    state.error === null &&
    !state.resting &&
    state.quitPrompt === null &&
    state.installPrompt === null

  const popupWindowOptions: Electron.BrowserWindowConstructorOptions = {
    webPreferences: REMOTE_PREFERENCES
  }

  // 페이지는 주소가 바뀔 때 스스로 포커스를 가져간다. 화면에 보이는 쪽이 포커스를 갖도록 바로잡는다.
  // 그대로 두면 글자가 가려진 페이지로 들어가고, 게임패드로 설정창을 누를 수 없다.
  const visiblePage = (): Electron.WebContents => popups.top() ?? web
  const focusVisible = (): void => {
    if (mainWindow.isDestroyed()) return
    const contents = siteVisible() ? visiblePage() : mainWindow.webContents
    if (!contents.isDestroyed()) contents.focus()
  }
  // 툴바를 쓰던 중이었으면 툴바로 돌려준다.
  let toolbarFocused = false
  mainWindow.webContents.on('focus', () => (toolbarFocused = true))
  const keepFocus = (contents: Electron.WebContents): void => {
    if (siteVisible() && contents === visiblePage()) {
      toolbarFocused = false
      return
    }
    setImmediate(() => {
      if (toolbarFocused && !mainWindow.isDestroyed()) mainWindow.webContents.focus()
      else focusVisible()
    })
  }

  const popups = createPopupStack(mainWindow, {
    area: siteArea,
    onActivity,
    onFocus: keepFocus,
    onInput: (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        runAction('back')
      } else onInput(event, input)
    },
    // 본인 확인처럼 로그인 창이 새 창을 열고 스스로 닫혀도 새 창은 남아 있어야 한다.
    onWindowOpen: (url) =>
      isPlainHttp(url)
        ? { action: 'deny' }
        : {
            action: 'allow',
            outlivesOpener: true,
            createWindow: popups.open,
            overrideBrowserWindowOptions: popupWindowOptions
          },
    onChange: () => {
      if (popups.count() === 0) saveLogin()
      if (siteVisible()) focusVisible()
      publish()
    }
  })

  const layout = (): void => {
    content.setBounds(siteArea())
    popups.layout()
  }
  layout()
  mainWindow.on('resize', layout)

  const publish = (): void => {
    if (mainWindow.isDestroyed()) return
    state.popupOpen = popups.count() > 0
    // 사이트 화면이 사라진 뒤에도 설정과 종료는 쓸 수 있어야 한다.
    if (!web.isDestroyed()) content.setVisible(siteVisible())
    popups.setVisible(siteVisible())
    mainWindow.webContents.send('launcher:state', state)
    repainter.request()
  }

  const finishInstallPicker = (choice: InstallChoice): void => {
    if (!pendingInstall) return
    const { resolve } = pendingInstall
    pendingInstall = null
    state.installPrompt = null
    publish()
    resolve(choice)
  }

  const chooseInstall: ChooseInstall = (candidates) => {
    if (mainWindow.isDestroyed()) return Promise.resolve({ kind: 'cancel' })
    const choices = new Map<string, InstallChoice>()
    const row = (
      choice: InstallChoice,
      display: Omit<InstallPromptRow, 'id'>
    ): InstallPromptRow => {
      const id = randomUUID()
      choices.set(id, choice)
      return { id, ...display }
    }
    return new Promise((resolve) => {
      pendingInstall = { choices, resolve }
      state.panelOpen = false
      state.quitPrompt = null
      state.installPrompt = [
        ...candidates.map((candidate) =>
          row(
            { kind: 'candidate', installPath: candidate.installPath },
            {
              label: candidate.displayPath,
              detail: `Steam ${candidate.steamItem} · 다른 Steam 항목에 설치됨 · 동작 미확인`
            }
          )
        ),
        row(
          { kind: 'setup' },
          { label: '공식 게임 설치 프로그램 실행', detail: '이 Steam 항목에 설치' }
        ),
        row({ kind: 'manual' }, { label: '실행 파일 직접 선택 (고급)' }),
        row({ kind: 'cancel' }, { label: '취소', safe: true })
      ]
      popups.closeAll()
      publish()
      mainWindow.webContents.focus()
    })
  }

  const load = (url: string): void => {
    // 실패는 did-fail-load에서 화면으로 알린다.
    if (!web.isDestroyed()) web.loadURL(url).catch(() => undefined)
  }

  const wake = (): void => {
    state.resting = false
    state.panelOpen = false
    if (web.isDestroyed()) return
    state.error = null
    web
      .loadURL(HOME_URL)
      .then(() => clearBackHistory(web))
      .catch(() => undefined)
  }

  // 런처가 Steam에 등록된 프로세스라서 게임 중에 끄면 게임도 함께 정리될 수 있다.
  const launchBusy = (): boolean => state.gameRunning || (options.isLaunchBusy?.() ?? false)

  const runAction = (action: ToolbarAction, value?: unknown): void => {
    if (pendingInstall) {
      if (action === 'back') finishInstallPicker({ kind: 'cancel' })
      else if (action === 'selectInstall' && typeof value === 'string') {
        const choice = pendingInstall.choices.get(value)
        if (choice) finishInstallPicker(choice)
      } else if (action === 'focusToolbar') mainWindow.webContents.focus()
      return
    }
    if (action === 'selectInstall') return
    // 종료 확인 중에는 B·Y 같은 다른 조작이 확인 화면만 닫는다. 설정 버튼은 바로 설정창으로 넘어간다.
    if (state.quitPrompt !== null && !QUIT_ACTIONS.includes(action)) {
      state.quitPrompt = null
      if (action !== 'togglePanel') {
        publish()
        return
      }
    }
    // 설정창에서 뒤로나 창 닫기를 누르면 설정창만 닫고, 뒤에 있는 사이트와 로그인 창은 그대로 둔다.
    if (state.panelOpen && (action === 'back' || action === 'closePopup')) {
      state.panelOpen = false
      publish()
      return
    }
    // 게임 중 쉬는 동안에도 사용자가 탐색을 요청하면 공식 사이트를 다시 연다.
    // 사이트 화면이 사라졌으면 옮길 곳이 없으므로 안내만 다시 보여 준다.
    if ((state.resting || web.isDestroyed()) && SITE_ACTIONS.includes(action)) {
      wake()
      publish()
      return
    }
    switch (action) {
      case 'quit':
        state.panelOpen = false
        state.quitPrompt = launchBusy() ? 'blocked' : 'confirm'
        break
      case 'confirmQuit':
        if (state.quitPrompt !== 'confirm') break
        if (launchBusy()) {
          state.quitPrompt = 'blocked'
          break
        }
        popups.closeAll()
        app.quit()
        return
      case 'cancelQuit':
        state.quitPrompt = null
        break
      case 'back':
        if (popups.closeTop()) break
        state.error = null
        goBackOrHome(web)
        break
      case 'closePopup':
        popups.closeTop()
        break
      case 'home':
        state.panelOpen = false
        state.error = null
        popups.closeAll()
        load(HOME_URL)
        break
      case 'reload':
      case 'retry':
        state.panelOpen = false
        if (state.error && retryUrl) {
          state.error = null
          load(retryUrl)
        } else {
          state.error = null
          // 지금 보이는 페이지를 새로 고친다. 팝업을 연 사이트를 새로 고치면 로그인 결과를 받을 곳이 사라진다.
          visiblePage().reload()
        }
        break
      case 'focusToolbar':
        mainWindow.webContents.focus()
        break
      case 'togglePanel':
        state.panelOpen = !state.panelOpen
        break
      case 'setPreferredClient':
        if (PREFERRED_CLIENTS.includes(value as PreferredClient)) {
          state.preferredClient = value as PreferredClient
          saveSettings({ preferredClient: state.preferredClient })
        }
        break
      case 'checkUpdate':
        if (!options.updater || ['checking', 'downloading', 'ready'].includes(state.update.phase))
          break
        options.updater.checkNow()
        break
      case 'installUpdate':
        if (!state.updateReady || !options.updater) break
        if (options.isLaunchBusy?.()) {
          void dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'Path of Exile 2',
            message: '게임 실행 중에는 업데이트를 적용할 수 없습니다.',
            detail: '게임을 종료한 뒤 다시 눌러주세요. 런처를 종료할 때도 자동으로 적용됩니다.'
          })
          break
        }
        options.updater.install()
        break
    }
    publish()
  }

  mainWindow.webContents.ipc.handle(
    'launcher:action',
    (_event, action: unknown, value: unknown) => {
      if (TOOLBAR_ACTIONS.includes(action as ToolbarAction)) {
        runAction(action as ToolbarAction, value)
      }
    }
  )
  mainWindow.webContents.ipc.handle('launcher:get-state', () => {
    return state
  })
  // 게임패드는 게임과 같이 쓰므로, 게임이 돌거나 런처 창이 앞에 없을 때 누른 버튼은 무시한다.
  mainWindow.webContents.ipc.handle(
    'launcher:gamepad',
    (_event, action: unknown, value: unknown) => {
      if (state.gameRunning || BrowserWindow.getFocusedWindow() === null) return
      if (GAMEPAD_ACTIONS.includes(action as ToolbarAction))
        runAction(action as ToolbarAction, value)
    }
  )

  const onInput = (event: Electron.Event, input: Electron.Input): void => {
    if (isZoomShortcut(input)) {
      event.preventDefault()
      return
    }
    const action = shortcutFor(input)
    if (action) {
      event.preventDefault()
      runAction(action)
    }
  }
  mainWindow.webContents.on('before-input-event', onInput)
  // 사이트가 window.close()를 부르거나 팝업이 사이트를 닫으면 화면이 사라진다. 새 화면을 만들어 홈을 다시 연다.
  let reopenedAt = -Infinity
  const onSiteClosed = (): void => {
    if (mainWindow.isDestroyed()) return
    popups.closeAll()
    // 닫히는 처리가 끝난 뒤에 새 화면을 만든다.
    setImmediate(reopenSite)
  }
  const reopenSite = (): void => {
    if (mainWindow.isDestroyed()) return
    mainWindow.contentView.removeChildView(content)
    // 열자마자 다시 닫히면 되풀이하지 않고 할 일을 알린다.
    if (performance.now() - reopenedAt < REOPEN_LIMIT_MS) {
      state.error = { kind: 'crash', description: '런처를 껐다가 다시 켜 주세요.' }
      publish()
      return
    }
    reopenedAt = performance.now()
    content = createSiteView()
    web = content.webContents
    // 팝업이 있으면 그 아래에 놓는다.
    mainWindow.contentView.addChildView(content, 0)
    watchSite()
    layout()
    state.error = null
    retryUrl = null
    load(state.resting ? 'about:blank' : HOME_URL)
    publish()
    if (siteVisible()) focusVisible()
  }

  const watchSite = (): void => {
    web.on('before-input-event', (event, input) => {
      if (!pendingInstall) onInput(event, input)
    })
    // Ctrl+휠 등으로 배율이 바뀌면 모바일 레이아웃으로 넘어갈 수 있어 다시 90%로 되돌린다.
    web.on('zoom-changed', () => web.setZoomFactor(ZOOM_FACTOR))

    web.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isReportableLoadFailure(errorCode, isMainFrame)) return
      retryUrl = validatedURL || retryUrl
      state.error = { kind: 'load', description: errorDescription }
      publish()
    })
    web.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      retryUrl = web.getURL() || HOME_URL
      state.error = { kind: 'crash', description: details.reason }
      // 같은 주소의 팝업은 사이트와 함께 죽는다. 남겨 두면 다시 시도한 뒤에 빈 화면으로 사이트를 가린다.
      popups.closeAll()
      publish()
    })
    web.once('destroyed', onSiteClosed)
    web.on('did-navigate', () => {
      // 로그인이 끝나면 페이지가 바뀌거나 로그인 창이 닫힌다.
      saveLogin()
      web.setZoomFactor(ZOOM_FACTOR)
      state.error = null
      retryUrl = null
      publish()
    })
    web.on('did-navigate-in-page', publish)

    web.on('focus', () => keepFocus(web))
    web.on('content-bounds-updated', (event) => event.preventDefault())
    web.on('input-event', onActivity)

    web.setWindowOpenHandler((details) => {
      if (isKakaoGamesUrl(details.url)) {
        return {
          action: 'allow',
          createWindow: popups.open,
          overrideBrowserWindowOptions: popupWindowOptions
        }
      }
      return { action: 'deny' }
    })

    blockHttp(web)
    web.on('will-navigate', (event, url) => {
      if (isLaunchUrl(url)) {
        // Origin Event Cancel
        event.preventDefault()

        if (!isLaunchAllowed(web, event.initiator)) {
          console.log('Ignored a launch request from an unverified page')
          return
        }

        void poe2Launch(mainWindow, url, chooseInstall)
      }
    })
  }
  watchSite()

  mainWindow.webContents.on('input-event', onActivity)
  mainWindow.on('focus', repainter.request)

  // Proton에서는 이 신호가 두 번 올 수 있다. 두 번째에 창을 다시 앞으로 띄우거나 업데이트를 또 확인하지 않는다.
  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
    options.updater?.onReadyToShow()
  })

  // 게임이 실행되는 동안 공식 사이트를 비워 런처가 CPU·메모리를 쓰지 않게 하고, 게임이 끝나면 다시 연다.
  const stopWatchingGame = onGameRunningChange((running) => {
    state.gameRunning = running
    if (running) {
      state.resting = true
      state.panelOpen = false
      if (state.quitPrompt === 'confirm') state.quitPrompt = 'blocked'
      popups.closeAll()
      load('about:blank')
    } else {
      // 게임이 끝났으니 '지금은 종료할 수 없어요' 안내도 함께 치운다.
      if (state.quitPrompt === 'blocked') state.quitPrompt = null
      if (state.resting) wake()
    }
    publish()
  })

  mainWindow.on('closed', () => {
    finishInstallPicker({ kind: 'cancel' })
    stopWatchingGame()
    repainter.stop()
    clearInterval(idleRepaint)
    popups.closeAll()
    if (!web.isDestroyed()) web.close()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  load(HOME_URL)

  return {
    window: mainWindow,
    setUpdateStatus: (patch: UpdateStatus): void => {
      const prev = state.update
      const next: UpdateStatus = {
        ...patch,
        version: patch.version ?? prev.version,
        checkedAt: prev.checkedAt,
        lastOk: prev.lastOk
      }
      if (['latest', 'available', 'ready'].includes(patch.phase)) {
        next.checkedAt = Date.now()
        next.lastOk = true
      } else if (patch.phase === 'error') {
        next.checkedAt = Date.now()
        next.lastOk = false
      }
      if (patch.phase !== 'downloading') delete next.percent
      state.update = next
      state.updateReady = patch.phase === 'ready'
      publish()
    }
  }
}

export function initializeApp(updater?: UpdaterHandlers, isLaunchBusy?: () => boolean): void {
  const controllers = new Set<WindowController>()
  let updateStatus: UpdateStatus | undefined

  const openWindow = (): void => {
    const controller = createWindow({ updater, isLaunchBusy, updateStatus })
    controllers.add(controller)
    controller.window.on('closed', () => controllers.delete(controller))
  }

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  app.whenReady().then(() => {
    // Set app user model id for windows
    electronApp.setAppUserModelId('com.drsasimi.poe2launcher')

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    // 기본 메뉴의 단축키(Ctrl+W 등)가 종료 확인 없이 런처를 닫지 않게 한다. 복사와 붙여넣기는 메뉴 없이도 된다.
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

    openWindow()

    app.on('activate', function () {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (BrowserWindow.getAllWindows().length === 0) openWindow()
    })
  })

  // Quit when all windows are closed, except on macOS. There, it's common
  // for applications and their menu bar to stay active until the user quits
  // explicitly with Cmd + Q.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  updater?.registerListeners((patch) => {
    updateStatus = { ...patch, version: patch.version ?? updateStatus?.version }
    controllers.forEach((controller) => controller.setUpdateStatus(patch))
  })
}
