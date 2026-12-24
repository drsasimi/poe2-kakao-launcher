export interface InstallPromptRow {
  id: string
  label: string
  detail?: string
  safe?: boolean
}

export interface LauncherState {
  preferredClient: 'kakao' | 'global' | 'ask'
  autoKeyboard: boolean
  keyboardType: 'launcher' | 'steam'
  keyboardOpen: boolean
  panelOpen: boolean
  error: { kind: 'load' | 'crash'; description: string } | null
  updateReady: boolean
  updateAvailable: boolean
  appVersion: string
  update: {
    phase: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'latest' | 'error' | 'off'
    version?: string
    percent?: number
    reason?: 'network' | 'server' | 'other'
    manual?: boolean
    checkedAt?: number
    lastOk?: boolean
  }
  popupOpen: boolean
  resting: boolean
  gameRunning: boolean
  quitPrompt: 'confirm' | 'blocked' | null
  installPrompt: InstallPromptRow[] | null
}

export interface LauncherAPI {
  action: (name: string, value?: unknown) => Promise<void>
  gamepad: (name: string, value?: unknown) => Promise<void>
  key: (key: string) => Promise<void>
  getState: () => Promise<LauncherState>
  onState: (callback: (state: LauncherState) => void) => void
}

declare global {
  interface Window {
    launcher: LauncherAPI
  }
}
