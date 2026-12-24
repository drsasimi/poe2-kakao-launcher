import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import { join } from 'path'
import { DEFAULT_SETTINGS, loadSettings, updateSettings } from '../settings'

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => 'fake-user-data') } }))

const files = new Map<string, string>()

vi.mock('fs', () => ({
  readFileSync: vi.fn((p: string) => {
    if (!files.has(p)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return files.get(p)
  }),
  writeFileSync: vi.fn((p: string, data: string) => files.set(p, data)),
  renameSync: vi.fn((from: string, to: string) => {
    files.set(to, files.get(from)!)
    files.delete(from)
  }),
  mkdirSync: vi.fn()
}))

const settingsPath = join('fake-user-data', 'settings.json')

describe('settings', () => {
  beforeEach(() => {
    files.clear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('uses Kakao launch when no settings file exists', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('falls back for corrupt values and drops the retired zoom field', () => {
    files.set(settingsPath, JSON.stringify({ preferredClient: 'bogus', zoomFactor: 1 }))
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
    files.set(settingsPath, '{not json')
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('keeps the automatic keyboard choice and ignores a non-boolean value', () => {
    files.set(settingsPath, JSON.stringify({ autoKeyboard: false }))
    expect(loadSettings().autoKeyboard).toBe(false)
    files.set(settingsPath, JSON.stringify({ autoKeyboard: 'no' }))
    expect(loadSettings().autoKeyboard).toBe(true)
  })

  it('keeps the keyboard choice and ignores an unknown one', () => {
    files.set(settingsPath, JSON.stringify({ keyboardType: 'steam' }))
    expect(loadSettings().keyboardType).toBe('steam')
    files.set(settingsPath, JSON.stringify({ keyboardType: 'other' }))
    expect(loadSettings().keyboardType).toBe('launcher')
  })

  it('persists updates through a temp file rename', () => {
    files.set(settingsPath, JSON.stringify({ preferredClient: 'kakao', zoomFactor: 0.95 }))
    const saved = updateSettings({ preferredClient: 'ask' })

    expect(saved).toEqual({
      schemaVersion: 1,
      preferredClient: 'ask',
      autoKeyboard: true,
      keyboardType: 'launcher'
    })
    expect(JSON.parse(files.get(settingsPath)!)).toEqual(saved)
    expect(files.has(`${settingsPath}.tmp`)).toBe(false)
    expect(fs.renameSync).toHaveBeenCalledWith(`${settingsPath}.tmp`, settingsPath)
  })
})
