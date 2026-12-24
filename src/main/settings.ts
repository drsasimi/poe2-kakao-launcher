import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'

export type PreferredClient = 'kakao' | 'global' | 'ask'
export type KeyboardType = 'launcher' | 'steam'

export interface Settings {
  schemaVersion: 1
  preferredClient: PreferredClient
  autoKeyboard: boolean
  keyboardType: KeyboardType
}

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 1,
  preferredClient: 'kakao',
  autoKeyboard: true,
  keyboardType: 'launcher'
}

const SETTINGS_FILE = 'settings.json'

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), SETTINGS_FILE)
}

function normalize(raw: unknown): Settings {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const preferredClient = ['kakao', 'global', 'ask'].includes(source.preferredClient as string)
    ? (source.preferredClient as PreferredClient)
    : DEFAULT_SETTINGS.preferredClient
  const autoKeyboard =
    typeof source.autoKeyboard === 'boolean' ? source.autoKeyboard : DEFAULT_SETTINGS.autoKeyboard
  const keyboardType = source.keyboardType === 'steam' ? 'steam' : DEFAULT_SETTINGS.keyboardType
  return { schemaVersion: 1, preferredClient, autoKeyboard, keyboardType }
}

export function loadSettings(): Settings {
  try {
    return normalize(JSON.parse(fs.readFileSync(getSettingsPath(), 'utf-8')))
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
      console.warn('Unable to read settings, using defaults:', error)
    }
    return { ...DEFAULT_SETTINGS }
  }
}

export function updateSettings(patch: Partial<Omit<Settings, 'schemaVersion'>>): Settings {
  const next = normalize({ ...loadSettings(), ...patch })
  const settingsPath = getSettingsPath()
  const tempPath = `${settingsPath}.tmp`
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  fs.writeFileSync(tempPath, JSON.stringify(next, null, 2))
  fs.renameSync(tempPath, settingsPath)
  return next
}
