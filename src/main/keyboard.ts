import type { KeyboardInputEvent, WebContents } from 'electron'
import { isSteamProton } from './repaint'

// 스팀덱 게임 모드에서 글자 입력칸을 누르면 화상 키보드를 띄운다. 런처 키보드(기본)와 Steam 키보드 중에서 고를 수 있다.
// Steam 키보드는 비 Steam 앱에서 자동으로 열리지 않아서(STEAM + X 필요), 런처가 Steam에 요청한다.
export const KEYBOARD_URL = 'steam://open/keyboard'
export const KEYBOARD_CLOSE_URL = 'steam://close/keyboard'

// Steam Proton에서 실행 중이고 데스크톱 모드(KDE)가 아닐 때만 자동으로 연다.
// 일반 Windows PC나 데스크톱 모드에서는 물리 키보드를 쓰므로 방해하지 않는다.
export function shouldAutoOpenKeyboard(env: Record<string, string | undefined>): boolean {
  if (!isSteamProton(env)) return false
  return env.XDG_CURRENT_DESKTOP?.toUpperCase() !== 'KDE'
}

export interface KeyboardControl {
  // force: 사용자가 버튼으로 직접 열었다. returned: 입력칸을 누른 것이 아니라 페이지가 포커스를 되찾았을 뿐이다.
  request: (options?: { force?: boolean; returned?: boolean }) => void
  // 런처가 연 키보드가 있을 때만 닫는다. STEAM + X로 직접 연 키보드는 건드리지 않는다.
  dismiss: () => void
  // 닫으려던 것만 취소한다. 닫혀 있는 키보드를 열지는 않는다.
  keep: () => void
}

// Enter를 누르면 페이지가 바로 다음 칸으로 넘어가기도 한다. 그때는 키보드를 닫지 않고 그대로 둔다.
// 닫기와 열기를 연달아 보내면 Proton에서 순서가 뒤바뀌어 키보드가 닫힌 채로 남을 수 있기 때문이다.
export const DISMISS_DELAY_MS = 400
// 다음 칸이 늦게 나타나면 닫은 직후에 다시 열게 된다. 같은 이유로 이만큼 띄운다.
// DISMISS_DELAY_MS보다 짧아야 미뤄 둔 열기가 다음 닫기보다 항상 먼저 나간다.
export const REOPEN_GAP_MS = 150

// 입력칸을 옮길 때마다 요청이 몰리지 않도록 자동 요청은 일정 간격으로 줄인다. 실패해도 런처 동작에는 영향이 없다.
// Steam 키보드가 떠 있는 동안에는 터치가 모두 Steam으로 가서 다른 버튼이 눌리지 않는다. 입력을 마치면(Enter, 로그인 창 닫힘) 바로 닫는다.
export function createSteamKeyboard(
  open: (url: string) => Promise<void>,
  now: () => number = Date.now,
  minGapMs = 1500,
  warn: (message: string, error: unknown) => void = console.warn
): KeyboardControl {
  let last = -Infinity
  let closedAt = -Infinity
  let opened = false
  let closing: ReturnType<typeof setTimeout> | undefined
  const keep = (): void => clearTimeout(closing)
  const sendOpen = (): void => {
    open(KEYBOARD_URL).catch((error: unknown) => {
      opened = false
      warn('Unable to open the Steam keyboard:', error)
    })
  }
  return {
    keep,
    request: ({ force = false } = {}): void => {
      keep()
      const time = now()
      if (!force && time - last < minGapMs) return
      last = time
      opened = true
      // 절전에서 깨어날 때처럼 시계가 뒤로 가도 이 간격보다 오래 기다리지 않는다.
      const wait = Math.min(closedAt + REOPEN_GAP_MS - time, REOPEN_GAP_MS)
      if (wait > 0) setTimeout(sendOpen, wait)
      else sendOpen()
    },
    dismiss: (): void => {
      keep()
      closing = setTimeout(() => {
        if (!opened) return
        opened = false
        closedAt = now()
        // 닫은 뒤 다시 칸을 누르면 간격 제한 없이 바로 열려야 한다.
        last = -Infinity
        open(KEYBOARD_CLOSE_URL).catch((error: unknown) =>
          warn('Unable to close the Steam keyboard:', error)
        )
      }, DISMISS_DELAY_MS)
    }
  }
}

export interface LauncherKeyboard extends KeyboardControl {
  // 사용자가 직접 닫거나 다른 화면으로 간다. 기다리지 않고 바로 닫는다.
  close: () => void
  // 페이지를 누르기 시작할 때 true, 누르기가 끝났을 때 false
  hold: (pressed: boolean) => void
}

// 손을 뗀 사실이 페이지에 먼저 전달되도록 잠깐 기다린다.
export const RELEASE_DELAY_MS = 50

// 런처 화면 아래쪽에 그리는 키보드. 뜨고 닫힐 때 페이지 크기가 바뀐다.
// 누르고 있는 동안 크기가 바뀌면 누른 자리가 어긋나 글자가 선택되거나 버튼이 눌리지 않는다. 그래서 손을 뗀 뒤에 바꾼다.
export function createLauncherKeyboard(show: (open: boolean) => void): LauncherKeyboard {
  let held = false
  let pending: boolean | undefined
  let closedByUser = false
  let closing: ReturnType<typeof setTimeout> | undefined
  let releasing: ReturnType<typeof setTimeout> | undefined
  const change = (open: boolean): void => {
    pending = undefined
    if (open) closedByUser = false
    show(open)
  }
  const apply = (open: boolean): void => {
    if (held) pending = open
    else change(open)
  }
  const keep = (): void => {
    clearTimeout(closing)
    if (pending === false) pending = undefined
  }
  return {
    keep,
    request: ({ force = false, returned = false } = {}): void => {
      keep()
      // 직접 닫은 뒤 페이지의 다른 곳을 누르거나 설정창을 닫으면 쓰던 칸이 포커스를 되찾는다. 그 칸을 누른 것이 아니므로 다시 열지 않는다.
      if (returned && closedByUser) return
      // 툴바 버튼으로 열 때는 페이지를 누르고 있지 않다. 손을 뗀 신호를 받지 못한 경우를 푼다.
      if (force) held = false
      apply(true)
    },
    dismiss: (): void => {
      clearTimeout(closing)
      pending = undefined
      closing = setTimeout(() => apply(false), DISMISS_DELAY_MS)
    },
    close: (): void => {
      clearTimeout(closing)
      closedByUser = true
      change(false)
    },
    hold: (pressed): void => {
      clearTimeout(releasing)
      if (pressed) {
        held = true
        return
      }
      releasing = setTimeout(() => {
        held = false
        if (pending !== undefined) change(pending)
      }, RELEASE_DELAY_MS)
    }
  }
}

const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/

// 런처 키보드가 보낼 수 있는 키: 영문, 숫자, 기호 한 글자와 지우기, Enter
export function isKeyboardKey(key: unknown): key is string {
  return typeof key === 'string' && /^([ -~]|Backspace|Enter)$/.test(key)
}

export function keyEvents(key: string): KeyboardInputEvent[] {
  if (key === 'Backspace') {
    return [
      { type: 'keyDown', keyCode: key },
      { type: 'keyUp', keyCode: key }
    ]
  }
  if (key === 'Enter') {
    return [
      { type: 'keyDown', keyCode: 'Return' },
      { type: 'char', keyCode: '\r' },
      { type: 'keyUp', keyCode: 'Return' }
    ]
  }
  const modifiers: KeyboardInputEvent['modifiers'] = SHIFTED.test(key) ? ['shift'] : []
  return [
    { type: 'keyDown', keyCode: key, modifiers },
    { type: 'char', keyCode: key, modifiers },
    { type: 'keyUp', keyCode: key, modifiers }
  ]
}

// 다른 회사 페이지를 담은 iframe은 따로 도는 프로세스다. sendInputEvent로 보낸 글자는 거기에 닿지 않고 바깥 페이지로 들어간다.
export function typesInOtherProcess(page: WebContents): boolean {
  return Boolean(page.focusedFrame && page.focusedFrame.processId !== page.mainFrame.processId)
}

// 그때만 개발자 도구와 같은 통로를 잠깐 열어 보낸다. 이 통로는 포커스가 있는 iframe을 따라간다.
export async function typeIntoFrame(page: WebContents, key: string): Promise<void> {
  const named = { Backspace: 8, Enter: 13 }[key]
  const text = key === 'Enter' ? '\r' : named ? undefined : key
  const event = {
    key,
    windowsVirtualKeyCode: named ?? (/[a-z0-9 ]/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0),
    modifiers: SHIFTED.test(key) ? 8 : 0
  }
  page.debugger.attach()
  try {
    const type = text ? 'keyDown' : 'rawKeyDown'
    await page.debugger.sendCommand('Input.dispatchKeyEvent', { ...event, type, text })
    await page.debugger.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
  } finally {
    page.debugger.detach()
  }
}
