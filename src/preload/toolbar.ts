import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('launcher', {
  action: (name: string, value?: unknown): Promise<void> =>
    ipcRenderer.invoke('launcher:action', name, value),
  gamepad: (name: string, value?: unknown): Promise<void> =>
    ipcRenderer.invoke('launcher:gamepad', name, value),
  key: (key: string): Promise<void> => ipcRenderer.invoke('launcher:key', key),
  getState: (): Promise<unknown> => ipcRenderer.invoke('launcher:get-state'),
  onState: (callback: (state: unknown) => void): void => {
    ipcRenderer.on('launcher:state', (_event, state) => callback(state))
  }
})
