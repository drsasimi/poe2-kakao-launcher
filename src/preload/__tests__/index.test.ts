import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (event: Record<string, unknown>) => void

const mocks = vi.hoisted(() => {
  // preload는 브라우저에서 돌지만 테스트는 Node에서 돌아서, 쓰는 만큼만 흉내 낸다.
  class HTMLElement {
    isContentEditable = false
  }
  class HTMLInputElement extends HTMLElement {
    readOnly = false
    constructor(public type = 'text') {
      super()
    }
  }
  class HTMLTextAreaElement extends HTMLElement {
    readOnly = false
  }
  const listeners = new Map<string, Listener>()
  const page = { innerHeight: 800 }
  const document = { activeElement: null as unknown }
  Object.assign(globalThis, {
    HTMLElement,
    HTMLInputElement,
    HTMLTextAreaElement,
    document,
    window: Object.assign(page, {
      addEventListener: (name: string, listener: Listener) => listeners.set(name, listener)
    })
  })
  Object.assign(process, { contextIsolated: true })
  return {
    HTMLElement,
    HTMLInputElement,
    HTMLTextAreaElement,
    document,
    listeners,
    page,
    send: vi.fn(),
    contextBridge: {
      exposeInMainWorld: vi.fn(),
      executeInMainWorld: vi.fn()
    }
  }
})

vi.mock('electron', () => ({
  contextBridge: mocks.contextBridge,
  ipcRenderer: { send: mocks.send }
}))

const fire = (name: string, target: unknown, more: Record<string, unknown> = {}): void =>
  mocks.listeners.get(name)!({ isTrusted: true, isComposing: false, target, ...more })
const sent = (): unknown[] => mocks.send.mock.calls.map(([channel]) => channel)

describe('page script', () => {
  beforeAll(async () => {
    await import('../index')
  })

  beforeEach(() => {
    mocks.send.mockClear()
    mocks.document.activeElement = null
  })

  it('reports focus on text fields only, and ignores events made by the page', () => {
    for (const type of ['text', 'password', 'email', 'tel']) {
      fire('focusin', new mocks.HTMLInputElement(type))
    }
    fire('focusin', new mocks.HTMLTextAreaElement())
    expect(sent()).toEqual(Array(5).fill('launcher:text-focus'))

    mocks.send.mockClear()
    fire('focusin', new mocks.HTMLInputElement('checkbox'))
    fire('focusin', new mocks.HTMLElement())
    fire('focusin', Object.assign(new mocks.HTMLInputElement(), { readOnly: true }))
    fire('focusin', new mocks.HTMLInputElement(), { isTrusted: false })
    expect(sent()).toEqual([])
  })

  it('reports a second press on the field that already has focus, once per press', () => {
    const field = new mocks.HTMLInputElement()
    // 처음 누를 때는 focusin이 알리므로 여기서는 보내지 않는다.
    fire('pointerdown', field)
    mocks.document.activeElement = field
    fire('click', field)
    expect(sent()).toEqual([])
    fire('pointerdown', field)
    fire('click', field)
    fire('click', field)
    expect(sent()).toEqual(['launcher:text-focus'])
  })

  it('reports Enter in one-line fields, but not while composing Hangul or in long text', () => {
    const enter = { key: 'Enter' }
    fire('keydown', new mocks.HTMLInputElement('password'), enter)
    expect(sent()).toEqual(['launcher:text-done'])

    mocks.send.mockClear()
    fire('keydown', new mocks.HTMLInputElement(), { ...enter, isComposing: true })
    fire('keydown', new mocks.HTMLInputElement(), { key: 'a' })
    fire('keydown', new mocks.HTMLInputElement('submit'), enter)
    fire('keydown', new mocks.HTMLTextAreaElement(), enter)
    expect(sent()).toEqual([])
  })

  it('tells a field that only got its focus back from one the user entered', () => {
    const field = new mocks.HTMLInputElement()
    mocks.document.activeElement = field
    fire('blur', mocks.page)
    fire('focus', mocks.page)
    fire('focusin', field)
    fire('focusin', new mocks.HTMLInputElement())
    fire('focusin', field)
    // 페이지 안의 칸이 받은 focus는 페이지가 돌아온 것이 아니다.
    fire('focus', field)
    fire('focusin', field)
    // 돌아온 뒤에 그 칸을 직접 누르면 누른 것으로 알린다.
    fire('focus', mocks.page)
    fire('focusin', field)
    fire('pointerdown', field)
    fire('click', field)
    expect(mocks.send.mock.calls).toEqual(
      [true, false, false, false, true, false].map((returned) => ['launcher:text-focus', returned])
    )
  })

  // 본인 확인 창 뒤에서 로그인 페이지가 다음 단계로 넘어가면 이렇게 된다. 키보드가 열려야 한다.
  it('does not mistake a field the page chose while out of sight for an old one', () => {
    const focusPage = (field: object): void => {
      mocks.document.activeElement = field as never
      fire('focus', mocks.page)
      fire('focusin', field as never)
    }
    mocks.document.activeElement = new mocks.HTMLInputElement()
    fire('blur', mocks.page)
    // 칸이 받은 blur는 페이지를 떠난 것이 아니다.
    const next = new mocks.HTMLInputElement()
    mocks.document.activeElement = next
    fire('blur', new mocks.HTMLInputElement())
    focusPage(next)
    fire('blur', mocks.page)
    focusPage(next)
    expect(mocks.send.mock.calls).toEqual([
      ['launcher:text-focus', false],
      ['launcher:text-focus', true]
    ])
  })

  it('reports a tap that ends outside any text field', () => {
    const button = new mocks.HTMLElement()
    fire('click', button)
    expect(sent()).toEqual(['launcher:text-leave'])
    mocks.send.mockClear()
    fire('click', button, { isTrusted: false })
    // 누른 뒤에도 입력칸에 있으면(지우기 버튼이 칸으로 돌려보낸 경우) 입력이 끝난 것이 아니다.
    mocks.document.activeElement = new mocks.HTMLInputElement()
    fire('click', button)
    expect(sent()).toEqual([])
  })

  it('keeps the field in view when the keyboard makes the page shorter', () => {
    const scrollIntoView = vi.fn()
    const resize = (height: number): void => {
      mocks.page.innerHeight = height
      fire('resize', mocks.page)
    }
    mocks.document.activeElement = Object.assign(new mocks.HTMLInputElement(), { scrollIntoView })
    resize(500)
    expect(scrollIntoView).toHaveBeenCalledOnce()
    resize(800)
    mocks.document.activeElement = Object.assign(new mocks.HTMLElement(), { scrollIntoView })
    resize(500)
    expect(scrollIntoView).toHaveBeenCalledOnce()
  })

  it('exposes nothing to the page', () => {
    expect(mocks.contextBridge.exposeInMainWorld).not.toHaveBeenCalled()
    expect(mocks.contextBridge.executeInMainWorld).not.toHaveBeenCalled()
    expect(Object.keys(mocks.page).sort()).toEqual(['addEventListener', 'innerHeight'])
  })
})
