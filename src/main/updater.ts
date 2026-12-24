import electronUpdater, { type AppUpdater } from 'electron-updater'
import type { LogFunctions } from 'electron-log'

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'latest'
  | 'error'
  | 'off'

export type UpdateFailure = 'network' | 'server' | 'other'

export interface UpdateStatus {
  phase: UpdatePhase
  version?: string
  percent?: number
  // 실패했을 때만: 원인 분류와, 사용자가 직접 눌러 확인한 것인지
  reason?: UpdateFailure
  manual?: boolean
  // 마지막으로 확인이 끝난 시각(ms)과 성공 여부
  checkedAt?: number
  lastOk?: boolean
}

// 서버가 연결만 받고 답하지 않으면 확인이 끝나지 않는다(Electron net 요청에는 시간 제한이 걸리지 않는다).
export const CHECK_TIMEOUT_MS = 60_000

export interface UpdaterHandlers {
  registerListeners: (onStatus: (patch: UpdateStatus) => void) => void
  onReadyToShow: () => void
  checkNow: () => void
  install: () => void
}

// 원본 오류 문장은 사용자에게 보이지 않고 로그에만 남긴다. 화면에는 원인 분류만 쓴다.
export function classifyUpdateError(error: unknown): UpdateFailure {
  const detail = error as { statusCode?: unknown; code?: unknown; message?: unknown } | null
  const text = `${String(detail?.code ?? '')} ${String(detail?.message ?? error ?? '')}`
  if (
    /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_PROXY|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|ENETDOWN/i.test(
      text
    )
  )
    return 'network'
  if (
    typeof detail?.statusCode === 'number' ||
    /HttpError|ETIMEDOUT|ERR_TIMED_OUT|\b[45]\d\d\b/.test(text)
  )
    return 'server'
  return 'other'
}

export function getAutoUpdater(): AppUpdater {
  // Using destructuring to access autoUpdater due to the CommonJS module of 'electron-updater'.
  // It is a workaround for ESM compatibility issues, see https://github.com/electron-userland/electron-builder/issues/7976.
  const { autoUpdater } = electronUpdater
  return autoUpdater
}

export function createUpdaterHandlers(log: Pick<LogFunctions, 'info' | 'error'>): UpdaterHandlers {
  let report: (patch: UpdateStatus) => void = () => undefined
  let manualCheck = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const check = (manual: boolean): void => {
    const updater = getAutoUpdater()
    let expired = false
    clearTimeout(timer)
    const ownTimer = setTimeout(() => {
      expired = true
      log.error('update check timed out')
      // electron-updater는 진행 중인 확인이 있으면 새로 요청하지 않는다. 연결을 닫아도 이미 보낸 요청은
      // 끝나지 않을 수 있어서, 기억해 둔 확인까지 지워야 '다시 확인'이 새 요청을 보낸다.
      void updater.netSession.closeAllConnections().catch(() => undefined)
      Object.assign(updater, { checkForUpdatesPromise: null })
      report({ phase: 'error', reason: 'server', manual })
    }, CHECK_TIMEOUT_MS)
    timer = ownTimer
    Promise.resolve(updater.checkForUpdates())
      .then((result) => {
        // 설치되지 않은 개발 실행에서는 업데이터가 아무 일도 하지 않는다.
        if (result === null) report({ phase: 'off' })
      })
      .catch((error: unknown) => {
        log.error('update check failed', error)
        // 시간이 넘어 포기한 확인은 이미 실패로 알렸다. 뒤늦은 오류가 새로 확인한 결과를 덮지 않게 한다.
        if (!expired) report({ phase: 'error', reason: classifyUpdateError(error), manual })
      })
      .finally(() => clearTimeout(ownTimer))
  }

  return {
    registerListeners: (onStatus): void => {
      report = onStatus
      const updater = getAutoUpdater()

      updater.on('checking-for-update', () => {
        log.info('Checking-for-update')
        onStatus({ phase: 'checking' })
      })

      updater.on('update-available', (info) => {
        log.info('Update-available', info?.version)
        onStatus({ phase: 'available', version: info?.version })
      })

      updater.on('update-not-available', () => {
        log.info('Update-not-available')
        onStatus({ phase: 'latest' })
      })

      updater.on('download-progress', (progress) => {
        onStatus({ phase: 'downloading', percent: Math.round(progress?.percent ?? 0) })
      })

      updater.on('error', (error, message) => {
        log.error('error', error)
        // 확인 실패는 check()가 직접 알린다. 여기서는 내려받기 같은 나머지 실패만 알린다.
        if (message?.startsWith('Cannot check for updates')) return
        onStatus({ phase: 'error', reason: classifyUpdateError(error), manual: manualCheck })
      })

      // 사용 중 강제 재시작을 막기 위해 바로 설치하지 않는다. 사용자가 적용을 누르거나 앱을 종료할 때 설치된다.
      updater.on('update-downloaded', (info) => {
        log.info('Ready-for-update')
        onStatus({ phase: 'ready', version: info?.version })
      })
    },
    onReadyToShow: (): void => {
      manualCheck = false
      check(false)
    },
    checkNow: (): void => {
      manualCheck = true
      check(true)
    },
    install: (): void => {
      getAutoUpdater().quitAndInstall()
    }
  }
}
