import { app, BrowserWindow } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { poe2Launch } from './poe2launch'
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
          backgroundColor: 'black'
        }
      }
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('kakaogamesstarter://')) {
      // Origin Event Cancel
      event.preventDefault()

      // 공식 사이트(https://*.kakaogames.com)에서 온 실행 요청만 처리한다.
      if (!isKakaoGamesUrl(mainWindow.webContents.getURL())) {
        console.log('Ignored a launch request from a non-Kakao Games page')
        return
      }

      // 오류 메시지에는 토큰이 들어가지 않는다(decodeURIComponent/spawn 오류).
      poe2Launch(mainWindow, url).catch((error) => {
        console.error('Launch failed:', error instanceof Error ? error.message : 'unknown error')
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
