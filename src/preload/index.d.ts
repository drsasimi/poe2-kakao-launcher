export interface InstallPromptRow {
  id: string
  label: string
  detail?: string
  safe?: boolean
}

export interface LauncherState {
  preferredClient: 'kakao' | 'global' | 'ask'
  panelOpen: boolean
  error: { kind: 'load' | 'crash'; description: string } | null
  popupOpen: boolean
  resting: boolean
  gameRunning: boolean
  quitPrompt: 'confirm' | 'blocked' | null
  installPrompt: InstallPromptRow[] | null
}

export interface LauncherAPI {
  action: (name: string, value?: unknown) => Promise<void>
  gamepad: (name: string, value?: unknown) => Promise<void>
  getState: () => Promise<LauncherState>
  onState: (callback: (state: LauncherState) => void) => void
}

declare global {
  interface Window {
    launcher: LauncherAPI
  }
}
