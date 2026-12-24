import { readFileSync } from 'fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REPEAT_DELAY_MS,
  REPEAT_MS,
  START_VIEW,
  createKeyInput,
  keyRows,
  pressKey,
  type KeyInput,
  type KeyboardView
} from '../keyboard'

const keysOf = (view: KeyboardView): string[] =>
  keyRows(view).flatMap((row) => row.map((k) => k.key))
const jamoOf = (view: KeyboardView, key: string): string | undefined =>
  keyRows(view)
    .flat()
    .find((spec) => spec.key === key)?.jamo

describe('launcher keyboard layout', () => {
  it('can type every printable ASCII character', () => {
    const typed = new Set([
      ...keysOf(START_VIEW),
      ...keysOf({ page: 'letters', shift: 'once' }),
      ...keysOf({ page: 'symbols', shift: 'off' })
    ])
    const missing = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter(
      (character) => !typed.has(character)
    )
    expect(missing).toEqual([])
  })

  it('shows each key once per page and keeps the editing keys on both pages', () => {
    for (const page of ['letters', 'symbols'] as const) {
      const keys = keysOf({ page, shift: 'off' })
      expect(new Set(keys).size).toBe(keys.length)
      expect(keys).toEqual(
        expect.arrayContaining(['Backspace', 'Enter', ' ', 'Page', 'Close', '1'])
      )
    }
  })

  it('marks the Korean letters of a standard two-set keyboard', () => {
    const letters = 'qwertyuiopasdfghjklzxcvbnm'
    expect([...letters].map((key) => jamoOf(START_VIEW, key)).join('')).toBe(
      'ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡ'
    )
    const shifted: KeyboardView = { page: 'letters', shift: 'lock' }
    expect([...'QWERTOPA'].map((key) => jamoOf(shifted, key)).join('')).toBe('ㅃㅉㄸㄲㅆㅒㅖㅁ')
    expect(jamoOf(START_VIEW, '1')).toBeUndefined()
  })
})

describe('launcher keyboard keys', () => {
  const type = (keys: string[], start = START_VIEW): [string, KeyboardView] =>
    keys.reduce<[string, KeyboardView]>(
      ([text, view], key) => {
        const result = pressKey(view, key)
        return [text + (result.send ?? ''), result.view]
      },
      ['', start]
    )

  it('capitalises one letter after Shift and all letters after a second Shift', () => {
    expect(type(['Shift', 'A'])).toEqual(['A', START_VIEW])
    expect(type(['Shift', '1', '_'])[1].shift).toBe('once')
    expect(type(['Shift', 'Shift', 'A', 'B'])).toEqual(['AB', { page: 'letters', shift: 'lock' }])
    expect(type(['Shift', 'Shift', 'Shift'])).toEqual(['', START_VIEW])
  })

  it('switches between letters and symbols without typing anything', () => {
    expect(type(['Page'])).toEqual(['', { page: 'symbols', shift: 'off' }])
    expect(type(['Shift', 'Page', '!', 'Page'])).toEqual(['!', START_VIEW])
  })
})

describe('launcher keyboard touches', () => {
  let typed: string[]
  let shown: KeyboardView
  let input: KeyInput

  beforeEach(() => {
    vi.useFakeTimers()
    typed = []
    shown = START_VIEW
    input = createKeyInput(
      (key) => typed.push(key),
      (view) => (shown = view)
    )
  })

  afterEach(() => vi.useRealTimers())

  it('types on touch, not on release, and only once per touch', () => {
    input.down('h', 700, 650)
    expect(typed).toEqual(['h'])
    input.up()
    input.down('h', 700, 650)
    input.up()
    expect(typed).toEqual(['h', 'h'])
    input.down(undefined, 5, 505)
    expect(typed).toEqual(['h', 'h'])
  })

  // 게임 모드는 둘째 손가락을 '누른 채로 포인터가 건너뜀'으로만 알려 준다.
  it('types the second key of two overlapping thumbs, even if the first thumb trembles', () => {
    input.down('h', 640, 650)
    input.move('a', 60, 650)
    input.move('h', 641, 651)
    input.move('a', 61, 650)
    input.up()
    input.down('n', 760, 710)
    expect(typed).toEqual(['h', 'a', 'n'])
  })

  // 자판이 바뀌면 대고 있는 손가락 밑의 키도 바뀐다.
  it('ignores a resting thumb after the other one switched the page', () => {
    input.down('p', 1000, 590)
    input.move('Page', 90, 765)
    expect(shown.page).toBe('symbols')
    input.move(')', 1002, 589)
    input.up()
    input.down('*', 780, 590)
    input.move('Page', 99, 760)
    input.move('i', 781, 590)
    expect(shown.page).toBe('letters')
    expect(typed).toEqual(['p', '*'])
  })

  // 어느 손가락을 떼든 손을 뗀 신호가 온다. 남은 손가락은 다음에 누를 때 다시 움직인다.
  it('tells a thumb that kept resting from one that pressed the same key again', () => {
    const overlap = (a: { x: number; y: number }, later = 100): string => {
      typed.length = 0
      input.reset()
      input.down('h', 640, 650)
      input.move('a', 60, 650)
      input.up()
      vi.advanceTimersByTime(later)
      input.down('n', 760, 710)
      vi.advanceTimersByTime(50)
      input.move('a', a.x, a.y)
      input.up()
      return typed.join('')
    }
    expect(overlap({ x: 62, y: 653 })).toBe('han')
    expect(overlap({ x: 66, y: 655 })).toBe('hana')
    // 한참 뒤에 다시 움직였으면 뗐다가 누른 것이다.
    expect(overlap({ x: 60, y: 650 }, 300)).toBe('hana')
  })

  it('follows a resting thumb that drifts while nothing is pressed', () => {
    input.down('h', 640, 650)
    input.move('a', 60, 650)
    input.up()
    for (let x = 60; x <= 120; x += 20) input.move('a', x, 650)
    input.down('n', 760, 710)
    input.move('a', 121, 650)
    expect(typed).toEqual(['h', 'a', 'n'])
  })

  it('remembers a resting thumb for as long as it keeps moving a little', () => {
    input.down('a', 60, 650)
    for (let i = 0; i < 30; i++) {
      input.move('7', 700, 535)
      input.move('a', 60 + (i % 2), 650)
      vi.advanceTimersByTime(100)
      input.up()
      vi.advanceTimersByTime(100)
      input.down('8', 810, 535)
      input.move('a', 60 + (i % 2), 651)
      vi.advanceTimersByTime(100)
      input.up()
      vi.advanceTimersByTime(100)
      input.down('9', 920, 535)
    }
    expect(typed.filter((key) => key === 'a')).toHaveLength(1)
  })

  it('does not erase again under a resting thumb', () => {
    input.down('Backspace', 1190, 535)
    input.move('a', 60, 650)
    input.up()
    input.down('s', 170, 650)
    input.move('Backspace', 1191, 535)
    vi.advanceTimersByTime(5000)
    expect(typed).toEqual(['Backspace', 'a', 's'])
  })

  it('keeps tracking a resting Backspace when the other thumb expires', () => {
    input.down('Backspace', 1190, 535)
    input.move('a', 60, 650)
    input.up()
    for (let i = 1; i <= 3; i++) {
      vi.advanceTimersByTime(100)
      input.up() // 버튼이 풀린 채 움직이면 renderer가 move 전에 호출한다.
      input.move('Backspace', 1190 + i, 535)
    }
    input.down('h', 640, 650)
    input.move('Backspace', 1194, 535)
    vi.advanceTimersByTime(600)
    expect(typed).toEqual(['Backspace', 'a', 'h'])
  })

  it('keeps the page key held through a pause between symbols', () => {
    input.down('Page', 90, 765)
    input.move('!', 110, 590)
    input.up()
    vi.advanceTimersByTime(350)
    input.down(']', 640, 650)
    input.move('Page', 91, 765)
    expect(shown.page).toBe('symbols')
  })

  it('keeps the symbols while the page key is held for several of them', () => {
    input.down('Page', 90, 765)
    input.move('!', 110, 590)
    input.up()
    for (const [i, key] of ['@', '#', '$'].entries()) {
      input.down(key, 220 + i * 110, 590)
      input.move('Page', 91, 765)
      input.up()
    }
    expect(shown.page).toBe('symbols')
    expect(typed).toEqual(['!', '@', '#', '$'])
  })

  it('types nothing for a press that did not start on the keyboard', () => {
    input.move('5', 550, 535)
    input.down('a', 60, 650)
    input.up()
    input.move('5', 550, 535)
    expect(typed).toEqual(['a'])
  })

  // Enter를 넣으면 페이지가 포커스를 가져가지만 손가락은 아직 닿아 있다.
  it('still takes the other thumb after losing focus, but stops erasing', () => {
    input.down('Enter', 1150, 650)
    input.stop()
    input.move('a', 60, 650)
    input.up()
    input.down('Backspace', 1190, 535)
    input.stop()
    vi.advanceTimersByTime(5000)
    expect(typed).toEqual(['Enter', 'a', 'Backspace'])
  })

  it('does not type the keys a finger slides over', () => {
    input.down('h', 640, 650)
    for (let x = 640; x <= 900; x += 20) input.move(x > 700 ? 'j' : 'h', x, 650)
    expect(typed).toEqual(['h'])
    // 넓은 키 위에서는 한 번에 멀리 끌리기도 한다.
    input.up()
    input.down(' ', 400, 765)
    input.move(' ', 480, 765)
    input.move(' ', 560, 765)
    input.up()
    input.down('Shift', 80, 710)
    input.up()
    input.down('H', 600, 650)
    input.move('h', 645, 650)
    expect(typed).toEqual(['h', ' ', 'H'])
  })

  // Shift를 뗐는지 알 수 없으므로, 대고 있어도 한 글자만 대문자다. 떨린다고 다시 켜지면 안 된다.
  it('capitalises one letter with Shift held under the other thumb', () => {
    input.down('Shift', 80, 710)
    expect(shown.shift).toBe('once')
    input.move('P', 1100, 590)
    input.move('Shift', 80, 711)
    input.move('p', 1100, 590)
    input.up()
    for (const [i, key] of ['o', 'i', 'u'].entries()) {
      vi.advanceTimersByTime(250)
      input.down(key, 990 - i * 110, 590)
      input.up()
    }
    input.down('y', 660, 590)
    input.move('Shift', 81, 711)
    expect(shown.shift).toBe('off')
    expect(typed).toEqual(['P', 'o', 'i', 'u', 'y'])
  })

  it('keeps capitals locked while both thumbs rest', () => {
    for (let i = 0; i < 2; i++) {
      input.down('Shift', 80, 710)
      input.up()
    }
    input.down('H', 640, 650)
    input.move('A', 60, 650)
    input.move('H', 641, 651)
    expect(shown.shift).toBe('lock')
    expect(typed).toEqual(['H', 'A'])
  })

  it('keeps erasing while held and stops on release, another key or closing', () => {
    const hold = (): void => {
      typed.length = 0
      input.down('Backspace', 1190, 535)
      vi.advanceTimersByTime(REPEAT_DELAY_MS + REPEAT_MS * 2)
      expect(typed).toEqual(['Backspace', 'Backspace', 'Backspace', 'Backspace'])
    }
    const stopped = (): void => {
      typed.length = 0
      vi.advanceTimersByTime(5000)
      expect(typed).toEqual([])
    }
    hold()
    input.up()
    stopped()
    hold()
    input.move('a', 60, 650)
    stopped()
    hold()
    input.reset()
    stopped()
  })

  it('starts from small letters each time it opens', () => {
    input.down('Page', 90, 765)
    expect(shown.page).toBe('symbols')
    input.reset()
    expect(shown).toEqual(START_VIEW)
    input.down('Shift', 80, 710)
    input.up()
    input.reset()
    input.down('a', 60, 650)
    expect(typed).toEqual(['a'])
  })
})

it('has the same height as the room the launcher makes for it', () => {
  const root = new URL('../../../', import.meta.url)
  const css = readFileSync(new URL('renderer/assets/main.css', root), 'utf-8')
  const app = readFileSync(new URL('main/app.ts', root), 'utf-8')
  const drawn = /#onscreen-keyboard \{[^}]*?\bheight: (\d+)px/.exec(css)![1]
  const reserved = /KEYBOARD_HEIGHT = (\d+)/.exec(app)![1]
  expect(drawn).toBe(reserved)
})
