import type { LauncherState } from '../../preload/index.d'
import { watchGamepads, type GamepadCommand } from './gamepad'
import { createKeyInput, keyRows, type KeyboardView } from './keyboard'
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

function drawKeyboard(view: KeyboardView): void {
  byId('onscreen-keyboard').replaceChildren(
    ...keyRows(view).map((row) => {
      const line = document.createElement('div')
      line.className = 'key-row'
      for (const { key, label, jamo, name, size } of row) {
        const button = document.createElement('button')
        button.type = 'button'
        // 십자키와 방향키로 툴바 버튼 사이를 옮길 때는 글자 키를 건너뛴다.
        button.tabIndex = -1
        if (key === 'Close') button.dataset.action = 'openKeyboard'
        else button.dataset.key = key
        button.textContent = label
        button.style.flexGrow = String(size ?? 1)
        if (name) button.setAttribute('aria-label', name)
        if (key === 'Shift') {
          button.setAttribute('aria-pressed', String(view.shift !== 'off'))
        }
        if (jamo) {
          const small = document.createElement('small')
          small.setAttribute('aria-hidden', 'true')
          small.textContent = jamo
          button.append(small)
        }
        line.append(button)
      }
      return line
    })
  )
}

const keyInput = createKeyInput((key) => void window.launcher.key(key), drawKeyboard)

function renderKeyboard(open: boolean): void {
  const keyboard = byId('onscreen-keyboard')
  if (keyboard.hidden === !open) return
  // 열 때마다 소문자 자판부터 시작하고, 닫히면 이어서 지우기를 멈춘다.
  if (open) keyInput.reset()
  else keyInput.up()
  keyboard.hidden = !open
}

function render(state: LauncherState): void {
  byId('close-popup').hidden = !state.popupOpen
  byId('settings').setAttribute('aria-pressed', String(state.panelOpen))

  const picking = state.installPrompt !== null
  const prompting = state.quitPrompt !== null || picking
  document.querySelectorAll<HTMLButtonElement>('#toolbar button').forEach((button) => {
    button.disabled = picking
  })
  // 런처 키보드는 페이지에 글자를 넣는 키보드라서 페이지가 가려져 있으면 열 수 없다.
  const covered = state.panelOpen || prompting || state.resting || state.error !== null
  const keyboardButton = byId<HTMLButtonElement>('keyboard')
  keyboardButton.disabled = picking || (covered && state.keyboardType === 'launcher')
  keyboardButton.setAttribute('aria-pressed', String(state.keyboardOpen))
  keyboardButton.title = state.keyboardOpen ? '키보드 닫기' : '키보드 열기'
  renderKeyboard(state.keyboardOpen)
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

  document.querySelectorAll<HTMLButtonElement>('[data-auto-keyboard]').forEach((button) => {
    button.setAttribute(
      'aria-checked',
      String((button.dataset.autoKeyboard === 'on') === state.autoKeyboard)
    )
  })

  document.querySelectorAll<HTMLButtonElement>('[data-keyboard-type]').forEach((button) => {
    button.setAttribute('aria-checked', String(button.dataset.keyboardType === state.keyboardType))
  })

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
    (button) => !button.disabled && button.tabIndex >= 0 && button.offsetParent !== null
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

function initKeyboard(): void {
  const keyboard = byId('onscreen-keyboard')
  const keyAt = (x: number, y: number): string | undefined =>
    document.elementFromPoint(x, y)?.closest('button')?.dataset.key
  keyboard.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    // 이 화면이 포커스를 받으면 첫 툴바 버튼이 선택된다. 글자를 넣는 중에는 선택 표시를 지운다.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const { clientX: x, clientY: y } = event
    if (event.button === 0) keyInput.down(keyAt(x, y), x, y)
  })
  keyboard.addEventListener('pointermove', (event) => {
    if (!(event.buttons & 1)) keyInput.up()
    // 화면을 한 번 그리는 사이의 움직임은 하나로 합쳐져 온다. 마지막 자리만 보면 그 사이 둘째 손가락이 누른 키를 놓친다.
    for (const { clientX: x, clientY: y } of event.getCoalescedEvents()) {
      keyInput.move(keyAt(x, y), x, y)
    }
  })
  // 툴바에서 누르기 시작해 키보드로 끌어온 것은 키를 누른 것이 아니다. 키보드보다 먼저 받아서 앞의 누르기를 끝낸다.
  for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
    window.addEventListener(type, keyInput.up, true)
  }
  // Enter를 넣으면 페이지가 포커스를 가져간다. 손은 아직 닿아 있을 수 있다.
  window.addEventListener('blur', keyInput.stop)
}

function init(): void {
  initKeyboard()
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
    } else if (target.dataset.autoKeyboard) {
      void window.launcher.action('setAutoKeyboard', target.dataset.autoKeyboard === 'on')
    } else if (target.dataset.keyboardType) {
      void window.launcher.action('setKeyboardType', target.dataset.keyboardType)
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
