import { app, BrowserWindow, dialog } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { getErrorCode, poe2Launch } from './poe2launch'
import electronUpdater, { type AppUpdater } from 'electron-updater'

export function getAutoUpdater(): AppUpdater {
  // Using destructuring to access autoUpdater due to the CommonJS module of 'electron-updater'.
  // It is a workaround for ESM compatibility issues, see https://github.com/electron-userland/electron-builder/issues/7976.
  const { autoUpdater } = electronUpdater
  return autoUpdater
}

const log = require('electron-log')

// 팝업은 https 이고 호스트가 kakaogames.com 또는 그 하위 도메인일 때만 연다.
// 주소 문자열에 'kakaogames.com'이 들어 있기만 한 다른 사이트(예: 쿼리 문자열)는 거부한다.
function isKakaoGamesUrl(raw: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  return (
    parsed.protocol === 'https:' && (host === 'kakaogames.com' || host.endsWith('.kakaogames.com'))
  )
}

// 런처 창에는 주소창이 없어 사용자가 접속한 곳을 확인할 수 없다. 암호화되지 않은 http 페이지로는 이동하지 못하게 한다.
// 카카오 계정, 본인 확인처럼 kakaogames.com이 아닌 https 페이지로 이동하는 정상 로그인 과정은 막지 않는다.
function blockHttp(contents: Electron.WebContents): void {
  const block = (event: Electron.Event, url: string): void => {
    if (/^http:/i.test(url)) event.preventDefault()
  }
  contents.on('will-navigate', block)
  contents.on('will-redirect', block)
}

// 팝업과, 팝업이 다시 여는 창에 적용한다.
function guardPopup(popup: BrowserWindow): void {
  blockHttp(popup.webContents)
  popup.webContents.setWindowOpenHandler(({ url }) => ({
    action: /^http:/i.test(url) ? 'deny' : 'allow'
  }))
  popup.webContents.on('did-create-window', guardPopup)
}

// 게임 실행은 메인 화면의 카카오게임즈 페이지가 직접 요청한 것만 받는다.
// 페이지 안의 프레임과 팝업은 주소를 바꾸는 순간에 요청하면 이동할 곳의 주소로 보일 수 있어 받지 않는다.
function isLaunchAllowed(
  contents: Electron.WebContents,
  initiator: Electron.WebFrameMain | null | undefined
): boolean {
  return initiator === contents.mainFrame && isKakaoGamesUrl(contents.getURL())
}

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      // 원격 홈페이지를 띄우는 창이라 preload(window.electron)를 붙이지 않는다.
      // 붙이면 홈페이지의 모든 스크립트가 런처의 환경변수와 IPC에 접근할 수 있다.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // 홈페이지는 너비 1280px 이하에서 게임 시작 버튼이 없는 모바일 레이아웃으로 바뀐다.
      // 스팀덱(1280x800)에서도 PC 레이아웃이 나오도록 축소해 CSS 너비를 약 1422px로 만든다.
      zoomFactor: 0.9
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    getAutoUpdater().checkForUpdates()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isKakaoGamesUrl(details.url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          frame: false,
          fullscreenable: false,
          parent: mainWindow,
          backgroundColor: 'black',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
        }
      }
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('did-create-window', guardPopup)
  blockHttp(mainWindow.webContents)

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('kakaogamesstarter://')) {
      // Origin Event Cancel
      event.preventDefault()

      if (!isLaunchAllowed(mainWindow.webContents, event.initiator)) {
        console.log('Ignored a launch request from an unverified page')
        return
      }

      // 오류 메시지에 실행 주소나 토큰이 섞일 수 있어 종류만 남긴다.
      poe2Launch(mainWindow, url).catch((error) => {
        console.error('Launch failed:', getErrorCode(error))
        if (mainWindow.isDestroyed()) return
        dialog.showMessageBox(mainWindow, {
          type: 'error',
          title: 'Path of Exile 2',
          message: '게임을 실행하지 못했습니다. 게임 시작 버튼을 다시 눌러 주세요.'
        })
      })
    }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  // 루트(/)는 게임 시작 버튼이 없는 poe2.kakaogames.com 으로 리다이렉트되므로 /main 으로 직접 진입
  mainWindow.loadURL('https://pathofexile2.kakaogames.com/main')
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

  createWindow()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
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

// In this file you can include the rest of your app"s specific main process
// code. You can also put them in separate files and require them here.

getAutoUpdater().on('checking-for-update', () => {
  log.info('Checking-for-update')
})

getAutoUpdater().on('error', (error) => {
  log.error('error', error)
})

getAutoUpdater().on('update-downloaded', () => {
  log.info('Ready-for-update')
  getAutoUpdater().quitAndInstall()
})
