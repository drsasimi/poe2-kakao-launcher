import electronUpdater, { type AppUpdater } from 'electron-updater'
import type { LogFunctions } from 'electron-log'

export interface UpdaterHandlers {
  registerListeners: () => void
  onReadyToShow: () => void
}

export function getAutoUpdater(): AppUpdater {
  // Using destructuring to access autoUpdater due to the CommonJS module of 'electron-updater'.
  // It is a workaround for ESM compatibility issues, see https://github.com/electron-userland/electron-builder/issues/7976.
  const { autoUpdater } = electronUpdater
  return autoUpdater
}

export function createUpdaterHandlers(log: Pick<LogFunctions, 'info' | 'error'>): UpdaterHandlers {
  return {
    registerListeners: (): void => {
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
    },
    onReadyToShow: (): void => {
      getAutoUpdater().checkForUpdates()
    }
  }
}
