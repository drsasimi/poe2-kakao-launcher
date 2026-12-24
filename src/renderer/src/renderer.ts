import type { LauncherState } from '../../preload/index.d'

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

let shownQuitPrompt: LauncherState['quitPrompt'] = null

function render(state: LauncherState): void {
  byId('close-popup').hidden = !state.popupOpen
  byId('settings').setAttribute('aria-pressed', String(state.panelOpen))

  const prompting = state.quitPrompt !== null
  byId('panel').hidden = !state.panelOpen
  byId('resting').hidden = state.panelOpen || prompting || !state.resting
  byId('error').hidden = state.panelOpen || prompting || state.resting || state.error === null
  byId('quit-confirm').hidden = state.quitPrompt !== 'confirm'
  byId('quit-blocked').hidden = state.quitPrompt !== 'blocked'
  if (state.error) {
    byId('error-title').textContent =
      state.error.kind === 'crash' ? '페이지가 응답하지 않습니다' : '페이지를 불러오지 못했습니다'
    byId('error-detail').textContent = state.error.description
  }

  document.querySelectorAll<HTMLButtonElement>('[data-client]').forEach((button) => {
    button.setAttribute('aria-checked', String(button.dataset.client === state.preferredClient))
  })

  // Enter를 한 번 더 눌러도 바로 종료되지 않게, 확인 화면이 뜨면 안전한 버튼에 포커스를 둔다.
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

function init(): void {
  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest('button')
    if (!target) return
    if (target.dataset.client) {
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
    } else if (event.key === 'Escape' && !byId('panel').hidden) {
      void window.launcher.action('togglePanel')
    } else if (event.key === 'Escape' && shownQuitPrompt !== null) {
      void window.launcher.action('cancelQuit')
    }
  })

  window.addEventListener('focus', () => {
    if (!(document.activeElement instanceof HTMLButtonElement)) moveFocus(1)
  })

  window.launcher.onState(render)
  void window.launcher.getState().then(render)
}

init()
