import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, dialog, type BrowserWindow } from 'electron'
import * as fs from 'fs'
import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { getErrorCode, poe2Launch } from '../poe2launch'

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  session: { fromPartition: vi.fn() }
}))

vi.mock('fs', () => ({
  readFileSync: vi.fn(),
  existsSync: vi.fn(),
  readdirSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn()
}))

vi.mock('child_process', () => ({ spawn: vi.fn() }))

const installPath = 'C:\\Fake Games\\Path of Exile2'
const executable = 'C:\\Fake Games\\Path of Exile2\\PathOfExile_x64_KG.exe'
const launchUrl = 'kakaogamesstarter://fakeGame%7CfakeStatus%7CfakeExe%7Cfake%20token%7CfakeUser'
const win = {} as BrowserWindow

function mockSpawn(event: 'spawn' | 'error', error?: Error): void {
  vi.mocked(spawn).mockImplementation(() => {
    const child = new EventEmitter()
    setImmediate(() => child.emit(event, error))
    return child as ChildProcess
  })
}

describe('poe2Launch', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    mockSpawn('spawn')
    vi.mocked(app.getPath).mockReturnValue('C:\\Fake App Data')
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ installPath }))
    vi.mocked(fs.existsSync).mockImplementation((filePath) => filePath === executable)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('spawns the Kakao client with --kakao, decoded token and userCode in order', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })

    await poe2Launch(win, launchUrl)

    expect(vi.mocked(spawn).mock.calls).toEqual([
      [executable, ['--kakao', 'fake token', 'fakeUser'], { cwd: installPath }]
    ])
  })

  it('spawns the global client without an argument array', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false })

    await poe2Launch(win, launchUrl)

    expect(vi.mocked(spawn).mock.calls).toEqual([[executable, { cwd: installPath }]])
  })

  it.each([0, 1])('rejects when the client cannot be started (choice %i)', async (response) => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response, checkboxChecked: false })
    mockSpawn('error', Object.assign(new Error('not found'), { code: 'ENOENT' }))

    await expect(poe2Launch(win, launchUrl)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([
    ['a missing token', 'kakaogamesstarter://fakeGame|fakeStatus|fakeExe'],
    ['a missing user code', 'kakaogamesstarter://fakeGame|fakeStatus|fakeExe|fakeToken|'],
    ['a control character', 'kakaogamesstarter://fakeGame|fakeStatus|fakeExe|fake%00|fakeUser']
  ])('does not start the Kakao client with %s', async (_, url) => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })

    await expect(poe2Launch(win, url)).rejects.toThrow('Invalid launch request')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('does not log the token or the user code', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })

    await poe2Launch(win, launchUrl)

    const output = JSON.stringify(vi.mocked(console.log).mock.calls)
    expect(output).toContain('Token:')
    expect(output).not.toContain('fake token')
    expect(output).not.toContain('fakeUser')
  })
})

describe('getErrorCode', () => {
  it('returns only the kind of error', () => {
    expect(getErrorCode(Object.assign(new Error('secret'), { code: 'EACCES' }))).toBe('EACCES')
    expect(getErrorCode(new URIError('secret'))).toBe('URIError')
    expect(getErrorCode('secret')).toBe('unknown error')
  })
})
