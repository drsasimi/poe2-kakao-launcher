import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, dialog, session, type BrowserWindow } from 'electron'
import * as fs from 'fs'
import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { getErrorCode, isLaunchActive, onGameRunningChange, poe2Launch } from '../poe2launch'
import type { PreferredClient } from '../settings'

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  session: { fromPartition: vi.fn() }
}))

vi.mock('fs', () => ({
  readFileSync: vi.fn(),
  promises: {
    readFile: vi.fn(),
    stat: vi.fn(),
    readdir: vi.fn(),
    mkdir: vi.fn(),
    writeFile: vi.fn(),
    mkdtemp: vi.fn(),
    rm: vi.fn()
  }
}))

vi.mock('child_process', () => ({ spawn: vi.fn() }))

const installPath = 'C:\\Fake Games\\Path of Exile2'
const executable = 'C:\\Fake Games\\Path of Exile2\\PathOfExile_x64_KG.exe'
const launchUrl = 'kakaogamesstarter://fakeGame%7CfakeStatus%7CfakeExe%7Cfake%20token%7CfakeUser'
const win = {
  isDestroyed: vi.fn(() => false),
  setProgressBar: vi.fn()
} as unknown as BrowserWindow
const setupDir = 'C:\\Fake App Data\\poe2-setup-abc123'
const missing = Object.assign(new Error('Not found'), { code: 'ENOENT' })

function setPreference(preferredClient: PreferredClient): void {
  vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ preferredClient }))
}

// 게임을 찾지 못했을 때 뜨는 창에서 '설치 프로그램 실행'을 누른다.
function chooseInstaller(): void {
  vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 1, checkboxChecked: false })
}

function setExistingFiles(...files: string[]): void {
  vi.mocked(fs.promises.stat).mockImplementation(async (filePath) => {
    if (!files.includes(String(filePath))) throw missing
    return { isFile: () => true } as fs.Stats
  })
}

type DownloadState = 'completed' | 'cancelled' | 'interrupted'

// 설치 파일을 받는 전용 세션. 받기를 끝내는 시점은 테스트가 정한다.
function mockSetupSession(urlChain?: string[]): {
  downloadURL: ReturnType<typeof vi.fn>
  finish: (state?: DownloadState) => void
  preventDefault: ReturnType<typeof vi.fn>
} {
  const events = new EventEmitter()
  const item = Object.assign(new EventEmitter(), {
    getURLChain: () => urlChain ?? [String(downloadURL.mock.calls[0][0])],
    setSavePath: vi.fn(),
    getReceivedBytes: () => 0,
    getTotalBytes: () => 0,
    cancel: () => item.emit('done', {}, 'cancelled')
  })
  const preventDefault = vi.fn()
  const downloadURL = vi.fn<(url: string) => void>(() =>
    queueMicrotask(() => events.emit('will-download', { preventDefault }, item))
  )
  vi.mocked(session.fromPartition).mockReturnValue(
    Object.assign(events, { downloadURL }) as unknown as Electron.Session
  )
  return {
    downloadURL,
    preventDefault,
    finish: (state = 'completed'): void => {
      if (state === 'interrupted') item.emit('updated', {}, state)
      else item.emit('done', {}, state)
    }
  }
}

function finishWhenRequested(setup: ReturnType<typeof mockSetupSession>): void {
  void vi.waitFor(() => expect(setup.downloadURL).toHaveBeenCalledOnce()).then(() => setup.finish())
}

describe('poe2Launch', () => {
  let child: EventEmitter

  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(win.isDestroyed).mockReturnValue(false)
    vi.mocked(fs.promises.mkdtemp).mockResolvedValue(setupDir)
    vi.mocked(fs.promises.rm).mockResolvedValue()
    vi.mocked(app.getPath).mockReturnValue('C:\\Fake App Data')
    setPreference('ask')
    vi.mocked(fs.promises.readFile).mockResolvedValue(JSON.stringify({ installPath }))
    setExistingFiles(executable)
    vi.mocked(fs.promises.readdir).mockRejectedValue(missing)
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })
    child = new EventEmitter()
    vi.mocked(spawn).mockImplementation(() => {
      queueMicrotask(() => child.emit('spawn'))
      return child as ChildProcess
    })
  })

  afterEach(() => {
    child.emit('exit', 0, null)
    vi.restoreAllMocks()
  })

  it('spawns the Kakao client with --kakao, decoded token and userCode in order', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })

    await poe2Launch(win, launchUrl)

    expect(vi.mocked(spawn).mock.calls).toEqual([
      [executable, ['--kakao', 'fake token', 'fakeUser'], { cwd: installPath, stdio: 'ignore' }]
    ])
    expect(dialog.showMessageBox).toHaveBeenCalledOnce()
  })

  it('spawns the global client without an argument array', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false })

    await poe2Launch(win, launchUrl)

    expect(vi.mocked(spawn).mock.calls).toEqual([
      [executable, { cwd: installPath, stdio: 'ignore' }]
    ])
    expect(dialog.showMessageBox).toHaveBeenCalledOnce()
  })

  it.each(['kakao', 'global'] as const)(
    'launches %s directly without asking',
    async (preference) => {
      setPreference(preference)

      await poe2Launch(win, launchUrl)

      expect(dialog.showMessageBox).not.toHaveBeenCalled()
      expect(vi.mocked(spawn).mock.calls).toEqual([
        preference === 'kakao'
          ? [
              executable,
              ['--kakao', 'fake token', 'fakeUser'],
              { cwd: installPath, stdio: 'ignore' }
            ]
          : [executable, { cwd: installPath, stdio: 'ignore' }]
      ])
    }
  )

  it('announces when the game starts and stops running', async () => {
    setPreference('kakao')
    const listener = vi.fn()
    const stop = onGameRunningChange(listener)

    await poe2Launch(win, launchUrl)
    expect(listener.mock.calls).toEqual([[true]])

    child.emit('exit', 0, null)
    expect(listener.mock.calls).toEqual([[true], [false]])
    stop()
  })

  it('blocks duplicate requests during resolution, client selection, spawn and game lifetime', async () => {
    let answer!: (result: Electron.MessageBoxReturnValue) => void
    let opened!: () => void
    const dialogOpened = new Promise<void>((resolve) => (opened = resolve))
    vi.mocked(dialog.showMessageBox).mockImplementationOnce(() => {
      opened()
      return new Promise((resolve) => (answer = resolve))
    })
    let started!: () => void
    const spawnCalled = new Promise<void>((resolve) => (started = resolve))
    vi.mocked(spawn).mockImplementationOnce(() => {
      started()
      return child as ChildProcess
    })

    const launch = poe2Launch(win, launchUrl)
    expect(isLaunchActive()).toBe(true)
    await poe2Launch(win, launchUrl)
    await dialogOpened
    await poe2Launch(win, launchUrl)
    expect(dialog.showMessageBox).toHaveBeenCalledOnce()
    answer({ response: 0, checkboxChecked: false })
    await spawnCalled
    expect(isLaunchActive()).toBe(true)
    await poe2Launch(win, launchUrl)
    child.emit('spawn')
    await launch
    expect(isLaunchActive()).toBe(true)
    await poe2Launch(win, launchUrl)
    expect(spawn).toHaveBeenCalledOnce()

    child.emit('exit', 0, null)
    expect(isLaunchActive()).toBe(false)
    await poe2Launch(win, launchUrl)
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('reports spawn failure without exposing credentials and releases the lock', async () => {
    setPreference('kakao')
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('error', new Error('spawn failed: fake token fakeUser')))
      return child as ChildProcess
    })

    await poe2Launch(win, launchUrl)

    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      win,
      expect.objectContaining({ type: 'error', message: expect.stringContaining('실행') })
    )
    expect(JSON.stringify(vi.mocked(dialog.showMessageBox).mock.calls)).not.toMatch(
      /fake token|fakeUser/
    )
    expect(vi.mocked(console.error).mock.calls).toEqual([['Launch failed:', 'Error']])
    expect(isLaunchActive()).toBe(false)
    child = new EventEmitter()
    await poe2Launch(win, launchUrl)
    expect(isLaunchActive()).toBe(true)
  })

  it.each([
    ['a missing token', 'kakaogamesstarter://fakeGame|fakeStatus|fakeExe'],
    ['a missing user code', 'kakaogamesstarter://fakeGame|fakeStatus|fakeExe|fakeToken|'],
    ['a control character', 'kakaogamesstarter://fakeGame|fakeStatus|fakeExe|fake%00|fakeUser'],
    ['a malformed address', 'kakaogamesstarter://fakeToken%ZZ']
  ])('reports a request with %s without starting the Kakao client', async (_, url) => {
    await poe2Launch(win, url)

    expect(spawn).not.toHaveBeenCalled()
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
      win,
      expect.objectContaining({ type: 'error' })
    )
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('fakeToken')
    expect(isLaunchActive()).toBe(false)
  })

  it('does not log the token or the user code', async () => {
    await poe2Launch(win, launchUrl)

    const output = JSON.stringify(vi.mocked(console.log).mock.calls)
    expect(output).toContain('Token:')
    expect(output).not.toMatch(/fake token|fakeUser/)
  })

  it('does not show a failure on a closed window', async () => {
    vi.mocked(win.isDestroyed).mockReturnValue(true)

    await poe2Launch(win, 'kakaogamesstarter://fake%ZZ')

    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(isLaunchActive()).toBe(false)
  })

  it('downloads the installer in its own session and folder', async () => {
    setExistingFiles()
    chooseInstaller()
    const setup = mockSetupSession()

    const launch = poe2Launch(win, launchUrl)
    await vi.waitFor(() => expect(setup.downloadURL).toHaveBeenCalledOnce())
    await poe2Launch(win, launchUrl)
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
      win,
      expect.objectContaining({ message: expect.stringContaining('이미 내려받고') })
    )
    expect(spawn).not.toHaveBeenCalled()
    setup.finish()
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce())
    child.emit('exit', 0, null)
    await launch

    expect(session.fromPartition).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledWith(expect.stringContaining('poe2-setup-abc123'))
    expect(fs.promises.rm).not.toHaveBeenCalled()
  })

  it.each(['cancelled', 'interrupted'] as const)(
    'reports a download that was %s, removes its folder and permits another request',
    async (state) => {
      setExistingFiles()
      chooseInstaller()
      const setup = mockSetupSession()

      const launch = poe2Launch(win, launchUrl)
      await vi.waitFor(() => expect(setup.downloadURL).toHaveBeenCalledOnce())
      await Promise.resolve()
      setup.finish(state)
      await launch

      expect(spawn).not.toHaveBeenCalled()
      expect(fs.promises.rm).toHaveBeenCalledWith(setupDir, expect.anything())
      expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
        win,
        expect.objectContaining({ type: 'error', message: expect.stringContaining('설치 중 오류') })
      )
      expect(isLaunchActive()).toBe(false)
    }
  )

  it('does not accept an installer that was redirected through http', async () => {
    setExistingFiles()
    chooseInstaller()
    const setup = mockSetupSession(['https://patch.example.invalid/', 'http://example.invalid/'])

    await poe2Launch(win, launchUrl)

    expect(setup.preventDefault).toHaveBeenCalledOnce()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('gives up when the installer server does not answer', async () => {
    vi.useFakeTimers()
    try {
      setExistingFiles()
      chooseInstaller()
      const setup = mockSetupSession()
      setup.downloadURL.mockImplementation(() => undefined)

      const launch = poe2Launch(win, launchUrl)
      await vi.waitFor(() => expect(setup.downloadURL).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(60_000)
      await launch

      expect(spawn).not.toHaveBeenCalled()
      expect(isLaunchActive()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the request locked while the installer runs and permits retry when it exits', async () => {
    setExistingFiles()
    chooseInstaller()
    const setup = mockSetupSession()
    finishWhenRequested(setup)
    let installerReady!: () => void
    const installerStarted = new Promise<void>((resolve) => (installerReady = resolve))
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(() => {
        child.emit('spawn')
        installerReady()
      })
      return child as ChildProcess
    })

    const launch = poe2Launch(win, launchUrl)
    await installerStarted
    expect(isLaunchActive()).toBe(true)
    await poe2Launch(win, launchUrl)
    expect(spawn).toHaveBeenCalledOnce()
    expect(setup.downloadURL).toHaveBeenCalledOnce()
    child.emit('exit', 1, null)
    await launch

    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2)
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
      win,
      expect.objectContaining({ type: 'info' })
    )
    expect(isLaunchActive()).toBe(false)
  })

  it('reports installer spawn failures separately from cancellation', async () => {
    setExistingFiles()
    chooseInstaller()
    const setup = mockSetupSession()
    finishWhenRequested(setup)
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('error', new Error('installer spawn failed')))
      return child as ChildProcess
    })

    await poe2Launch(win, launchUrl)

    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2)
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
      win,
      expect.objectContaining({ type: 'error', message: expect.stringContaining('설치 중 오류') })
    )
    expect(isLaunchActive()).toBe(false)
  })

  it('replaces an invalid cache with the known install path found asynchronously', async () => {
    setPreference('kakao')
    const detected = 'D:\\Kakaogames\\Path of Exile2'
    const detectedExe = `${detected}\\PathOfExile_x64_KG.exe`
    setExistingFiles(detectedExe)

    await poe2Launch(win, launchUrl)

    expect(fs.promises.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('poe2-install-path.json'),
      JSON.stringify({ installPath: detected }, null, 2)
    )
    expect(spawn).toHaveBeenCalledWith(detectedExe, ['--kakao', 'fake token', 'fakeUser'], {
      cwd: detected,
      stdio: 'ignore'
    })
  })

  it('caches a fast-scan match and excludes Z: from directory enumeration', async () => {
    setPreference('kakao')
    const detected = 'Y:\\Games\\Path of Exile2'
    const detectedExe = `${detected}\\PathOfExile_x64_KG.exe`
    setExistingFiles(detectedExe)
    const readdir: (root: fs.PathLike, options: { withFileTypes: true }) => Promise<fs.Dirent[]> =
      fs.promises.readdir
    vi.mocked(readdir).mockImplementation(async (root) => {
      if (root !== 'Y:\\') throw missing
      return [{ name: 'Games', isDirectory: (): boolean => true }] as unknown as fs.Dirent[]
    })

    await poe2Launch(win, launchUrl)

    expect(fs.promises.readdir).toHaveBeenCalledWith('Y:\\', { withFileTypes: true })
    expect(fs.promises.readdir).not.toHaveBeenCalledWith('Z:\\', expect.anything())
    expect(fs.promises.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('poe2-install-path.json'),
      JSON.stringify({ installPath: detected }, null, 2)
    )
    expect(spawn).toHaveBeenCalledWith(detectedExe, ['--kakao', 'fake token', 'fakeUser'], {
      cwd: detected,
      stdio: 'ignore'
    })
  })

  it('opens the native file picker only when manual selection is chosen', async () => {
    setExistingFiles()
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await poe2Launch(win, launchUrl)
    expect(dialog.showOpenDialog).toHaveBeenCalledOnce()
    expect(session.fromPartition).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('getErrorCode', () => {
  it('returns only the kind of error', () => {
    expect(getErrorCode(Object.assign(new Error('secret'), { code: 'EACCES' }))).toBe('EACCES')
    expect(getErrorCode(new URIError('secret'))).toBe('URIError')
    expect(getErrorCode('secret')).toBe('unknown error')
  })
})
