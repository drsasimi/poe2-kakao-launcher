import type { LauncherState } from '../../preload/index.d'
import { watchGamepads, type GamepadCommand } from './gamepad'
import { describeUpdate } from './updateView'

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

let shownQuitPrompt: LauncherState['quitPrompt'] = null
let shownInstallPromptId: string | undefined

function renderInstallPicker(rows: LauncherState['installPrompt']): void {
  byId('install-picker').hidden = rows === null
  const promptId = rows?.[0].id
  if (promptId === shownInstallPromptId) return
  shownInstallPromptId = promptId
  const choices = byId('install-choices')
  choices.replaceChildren()
  if (!rows) return
  let safeButton: HTMLButtonElement | undefined
  for (const row of rows) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.installChoice = row.id
    button.textContent = row.label
    if (row.detail) {
      const detail = document.createElement('span')
      detail.className = 'hint'
      detail.textContent = row.detail
      button.append(detail)
    }
    choices.append(button)
    if (row.safe) safeButton = button
  }
  safeButton?.focus()
}

function renderUpdate(state: LauncherState, picking: boolean): void {
  const view = describeUpdate(state.update, state.appVersion)
  byId('update').dataset.tone = view.tone
  byId('update-label').textContent = view.label
  byId('update').title = view.detail
  byId('update-detail').textContent = view.detail
  const bar = byId<HTMLProgressElement>('update-progress')
  bar.hidden = view.progress === null
  if (view.progress !== null) bar.value = view.progress
  const action = byId<HTMLButtonElement>('update-action')
  action.dataset.action = view.action
  action.setAttribute('aria-label', view.actionLabel)
  action.title = view.actionLabel
  action.disabled = picking || view.actionDisabled
  const text = byId('update-action-text')
  text.hidden = view.actionText === null
  text.textContent = view.actionText ?? ''
  byId('update-icon-check').hidden = view.action !== 'checkUpdate'
  byId('update-icon-apply').hidden = view.action !== 'installUpdate'
}

function render(state: LauncherState): void {
  byId('close-popup').hidden = !state.popupOpen
  byId('settings').setAttribute('aria-pressed', String(state.panelOpen))

  const picking = state.installPrompt !== null
  const prompting = state.quitPrompt !== null || picking
  document.querySelectorAll<HTMLButtonElement>('#toolbar button').forEach((button) => {
    button.disabled = picking
  })
  renderUpdate(state, picking)
  byId('panel').hidden = picking || !state.panelOpen
  byId('resting').hidden = state.panelOpen || prompting || !state.resting
  byId('error').hidden = state.panelOpen || prompting || state.resting || state.error === null
  byId('quit-confirm').hidden = state.quitPrompt !== 'confirm'
  byId('quit-blocked').hidden = state.quitPrompt !== 'blocked'
  renderInstallPicker(state.installPrompt)
  if (state.error) {
    byId('error-title').textContent =
      state.error.kind === 'crash' ? '페이지가 응답하지 않습니다' : '페이지를 불러오지 못했습니다'
    byId('error-detail').textContent = state.error.description
  }

  document.querySelectorAll<HTMLButtonElement>('[data-client]').forEach((button) => {
    button.setAttribute('aria-checked', String(button.dataset.client === state.preferredClient))
  })

  // A를 한 번 더 눌러도 바로 종료되지 않게, 확인 화면이 뜨면 안전한 버튼에 포커스를 둔다.
  if (state.quitPrompt !== shownQuitPrompt && state.quitPrompt !== null) {
    byId(`quit-${state.quitPrompt}`).querySelector<HTMLButtonElement>('[data-default]')?.focus()
  }
  shownQuitPrompt = state.quitPrompt
}

function focusableButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
    (button) => !button.disabled && button.offsetParent !== null
  )
}

function moveFocus(step: number): void {
  const buttons = focusableButtons()
  if (buttons.length === 0) return
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = index === -1 ? 0 : (index + step + buttons.length) % buttons.length
  buttons[next].focus()
}

function onGamepad(command: GamepadCommand): void {
  if (command === 'previous' || command === 'next') {
    // 사이트를 보고 있을 때 십자키를 누르면 먼저 툴바로 옮긴다.
    if (document.hasFocus()) moveFocus(command === 'next' ? 1 : -1)
    else void window.launcher.gamepad('focusToolbar')
  } else if (command === 'activate') {
    if (document.hasFocus() && document.activeElement instanceof HTMLButtonElement) {
      const id = document.activeElement.dataset.installChoice
      if (id) void window.launcher.gamepad('selectInstall', id)
      else document.activeElement.click()
    }
  } else {
    void window.launcher.gamepad(command)
  }
}

function init(): void {
  // 게임패드는 게임과 같이 쓰므로 게임이 도는 동안에는 읽지 않는다.
  const setGamepadActive = watchGamepads(onGamepad)
  const apply = (state: LauncherState): void => {
    render(state)
    setGamepadActive(!state.gameRunning)
  }
  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest('button')
    if (!target) return
    if (target.dataset.installChoice) {
      void window.launcher.action('selectInstall', target.dataset.installChoice)
    } else if (target.dataset.client) {
      void window.launcher.action('setPreferredClient', target.dataset.client)
    } else if (target.dataset.action) {
      void window.launcher.action(target.dataset.action)
    }
  })

  // 키보드 방향키로도 버튼 사이를 이동할 수 있다.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(-1)
    } else if (event.key === 'Escape' && shownInstallPromptId !== undefined) {
      void window.launcher.action('back')
    } else if (event.key === 'Escape' && !byId('panel').hidden) {
      void window.launcher.action('togglePanel')
    } else if (event.key === 'Escape' && shownQuitPrompt !== null) {
      void window.launcher.action('cancelQuit')
    }
  })

  window.addEventListener('focus', () => {
    if (!(document.activeElement instanceof HTMLButtonElement)) moveFocus(1)
  })

  window.launcher.onState(apply)
  void window.launcher.getState().then(apply)
}

init()
