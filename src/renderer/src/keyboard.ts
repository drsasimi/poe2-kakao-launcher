// 런처 키보드의 자판 배치와 Shift 상태. 화면에 그리는 일은 renderer.ts가 한다.
export type Page = 'letters' | 'symbols'
// once: 다음 한 글자만 대문자, lock: 끌 때까지 대문자
export type Shift = 'off' | 'once' | 'lock'

export interface KeyboardView {
  page: Page
  shift: Shift
}

export interface KeySpec {
  // 페이지에 보낼 글자나 키 이름. Shift와 Page는 자판만 바꾸고 Close는 키보드를 닫는다.
  key: string
  label: string
  // 비밀번호를 한글 자판 기준으로 외운 사람을 위해 작게 적는 자모
  jamo?: string
  // 소리로 읽어 줄 이름. 없으면 label을 읽는다.
  name?: string
  size?: number
}

export const START_VIEW: KeyboardView = { page: 'letters', shift: 'off' }

const JAMO = new Map(
  [
    ['qwertyuiop', 'ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ'],
    ['asdfghjkl', 'ㅁㄴㅇㄹㅎㅗㅓㅏㅣ'],
    ['zxcvbnm', 'ㅋㅌㅊㅍㅠㅜㅡ'],
    ['QWERTYUIOP', 'ㅃㅉㄸㄲㅆㅛㅕㅑㅒㅖ'],
    ['ASDFGHJKL', 'ㅁㄴㅇㄹㅎㅗㅓㅏㅣ'],
    ['ZXCVBNM', 'ㅋㅌㅊㅍㅠㅜㅡ']
  ].flatMap(([letters, jamo]) => [...letters].map((letter, i) => [letter, jamo[i]] as const))
)

const keys = (characters: string): KeySpec[] =>
  [...characters].map((key) => ({ key, label: key, jamo: JAMO.get(key) }))

const BACKSPACE: KeySpec = { key: 'Backspace', label: '지우기', size: 1.5 }
const ENTER: KeySpec = { key: 'Enter', label: 'Enter', size: 2 }
const SPACE: KeySpec = { key: ' ', label: '', name: '띄어쓰기', size: 7.5 }
const CLOSE: KeySpec = { key: 'Close', label: '닫기', size: 1.5 }

export function keyRows({ page, shift }: KeyboardView): KeySpec[][] {
  const numbers = [...keys('1234567890'), BACKSPACE]
  const bottom = (label: string): KeySpec[] => [{ key: 'Page', label, size: 1.5 }, SPACE, CLOSE]
  if (page === 'symbols') {
    return [
      numbers,
      keys('!@#$%^&*()~'),
      [...keys('-_=+[]{}\\'), ENTER],
      keys('|`;:\'",.<>/?'),
      bottom('ABC')
    ]
  }
  const letters = (row: string): KeySpec[] => keys(shift === 'off' ? row : row.toUpperCase())
  return [
    numbers,
    [...letters('qwertyuiop'), ...keys('@')],
    [...letters('asdfghjkl'), ENTER],
    [
      { key: 'Shift', label: shift === 'lock' ? 'Shift 고정' : 'Shift', size: 1.5 },
      ...letters('zxcvbnm'),
      ...keys('-_.')
    ],
    bottom('!#$')
  ]
}

const NEXT_SHIFT: Record<Shift, Shift> = { off: 'once', once: 'lock', lock: 'off' }

export function pressKey(
  view: KeyboardView,
  key: string
): { view: KeyboardView; send: string | null } {
  if (key === 'Shift') return { view: { ...view, shift: NEXT_SHIFT[view.shift] }, send: null }
  if (key === 'Page') {
    return {
      view: { page: view.page === 'letters' ? 'symbols' : 'letters', shift: 'off' },
      send: null
    }
  }
  const used = view.shift === 'once' && /^[A-Z]$/.test(key)
  return { view: used ? { ...view, shift: 'off' } : view, send: key }
}

export const REPEAT_DELAY_MS = 450
export const REPEAT_MS = 70
// 손가락을 끄는 것과 다른 손가락이 새로 닿은 것을 가르는 거리
const JUMP_PX = 40
// 대고 있는 손가락이 떨린 것과 같은 키를 다시 누른 것은 신호가 같다. 방금 있던 자리에서 이만큼 안이면 떨린 것으로 본다.
// 두 엄지 타자를 흉내 낸 모의실험에서 잘못 들어가는 글자가 가장 적었던 값이다.
const RESTING_PX = 5
const RESTING_MS = 250
// Shift와 자판 전환 키는 누른 채로 다른 글자를 치는 일이 많아 더 오래 기억한다.
const HOLDING_MS = 1000

interface Finger {
  // 처음 닿은 키. Shift로 자판이 바뀌어도 같은 키로 보도록 소문자로 적는다.
  key: string | undefined
  x: number
  y: number
  // 지금 닿아 있는 것이 확실한지. 둘 중 하나를 떼면 어느 쪽인지 알 수 없다.
  touching: boolean
  seen: number
}

export interface KeyInput {
  // key가 없으면 글자 키가 아닌 곳을 눌렀다.
  down: (key: string | undefined, x: number, y: number) => void
  // 누르고 있지 않을 때의 움직임도 받는다. 대고 있는 손가락을 놓치지 않기 위해서다.
  move: (key: string | undefined, x: number, y: number) => void
  up: () => void
  // 이어서 지우던 것만 멈춘다.
  stop: () => void
  // 소문자 자판으로 되돌린다.
  reset: () => void
}

// 누르는 순간 글자를 넣고, 지우기는 누르고 있으면 이어서 지운다.
//
// 게임 모드는 터치를 마우스 하나로 바꿔 준다. 두 엄지로 빨리 치면 이렇게 보인다.
// - 첫 손가락을 떼기 전에 둘째가 닿으면, 새로 누른 신호 없이 포인터만 그 자리로 건너뛴다. 이것도 누른 것으로 본다.
// - 대고 있는 손가락이 조금만 떨려도 포인터가 그 자리로 돌아온다. 누른 것이 아니므로 글자를 넣지 않는다.
// - 어느 손가락을 떼든 손을 뗀 신호가 온다. 남은 손가락은 다음에 누를 때 다시 움직일 수 있다.
// 자판이 바뀌면 같은 자리의 키도 바뀌므로, 키 이름이 아니라 손가락의 위치로 가른다.
export function createKeyInput(
  send: (key: string) => void,
  draw: (view: KeyboardView) => void
): KeyInput {
  let view = START_VIEW
  let pressed = false
  let fingers: Finger[] = []
  let repeating: ReturnType<typeof setTimeout> | undefined
  const stop = (): void => clearTimeout(repeating)
  const eraseAgain = (): void => {
    send('Backspace')
    repeating = setTimeout(eraseAgain, REPEAT_MS)
  }
  // 뗀 것으로 보이는 손가락은 잊는다.
  const forgetLifted = (): void => {
    const now = performance.now()
    fingers = fingers.filter(({ key, touching, seen }) => {
      const limit = key === 'shift' || key === 'page' ? HOLDING_MS : RESTING_MS
      return touching || now - seen <= limit
    })
  }
  const touch = (key: string | undefined, x: number, y: number): void => {
    const name = key?.toLowerCase()
    // 같은 키를 새로 눌렀으면 거기 있던 손가락은 이미 뗐다.
    fingers = fingers.filter((finger) => finger.key !== name)
    fingers.push({ key: name, x, y, touching: true, seen: performance.now() })
    if (key === undefined) return
    stop()
    const result = pressKey(view, key)
    if (result.send !== null) send(result.send)
    if (result.send === 'Backspace') repeating = setTimeout(eraseAgain, REPEAT_DELAY_MS)
    if (result.view !== view) draw((view = result.view))
  }
  const up = (): void => {
    stop()
    // 다른 손가락의 기록이 만료되어 하나만 남아도 그 손가락을 뗀 것은 아니다.
    if (pressed && fingers.length === 1) fingers = []
    pressed = false
    forgetLifted()
    for (const finger of fingers) {
      if (finger.touching) Object.assign(finger, { touching: false, seen: performance.now() })
    }
  }
  return {
    down: (key, x, y): void => {
      up()
      pressed = true
      touch(key, x, y)
    },
    move: (key, x, y): void => {
      forgetLifted()
      const known = fingers.find((finger) => {
        const distance = Math.hypot(x - finger.x, y - finger.y)
        if (pressed && !finger.touching) return distance <= RESTING_PX
        // 넓은 키 위에서 빨리 끌면 한 번에 멀리 가기도 한다.
        return distance <= JUMP_PX || (pressed && finger.key === key?.toLowerCase())
      })
      if (known) Object.assign(known, { x, y, touching: pressed, seen: performance.now() })
      else if (pressed) touch(key, x, y)
    },
    up,
    stop,
    reset: (): void => {
      up()
      fingers = []
      draw((view = START_VIEW))
    }
  }
}
