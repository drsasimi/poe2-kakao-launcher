import { ipcRenderer } from 'electron'

// 사이트와 카카오 로그인 창에서 입력칸을 고르고 떠난 것만 런처에 알린다. 칸의 내용은 읽지 않는다.
// 원격 페이지에 붙으므로 contextBridge로 API를 노출하지 않는다.

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit'
])

function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return !target.readOnly
  if (target instanceof HTMLInputElement) {
    return !target.readOnly && !NON_TEXT_INPUT_TYPES.has(target.type)
  }
  return target instanceof HTMLElement && target.isContentEditable
}

// 입력칸에 포커스가 가면 런처에 알린다. 사용자가 누른 경우와 페이지가 스스로 포커스를 준 경우 모두 해당한다.
// 페이지가 만든 가짜 이벤트(isTrusted=false)는 무시한다.
// 런처는 알림을 보낸 페이지의 주소를 다시 확인한다.
// returned: 툴바를 쓰다가 페이지로 돌아와서, 누르지 않은 예전 칸이 포커스를 되찾았다.
const reportTextFocus = (returned = false): void =>
  ipcRenderer.send('launcher:text-focus', returned)

// 가려져 있는 동안 페이지가 새로 고른 칸은 여기에 들지 않는다. 화면에 나올 때 키보드가 열려야 한다.
let left: Element | null = null
let returning: Element | null = null
window.addEventListener(
  'blur',
  (event) => {
    if (event.target === window) left = document.activeElement
  },
  true
)
window.addEventListener(
  'focus',
  (event) => {
    if (event.target === window) returning = document.activeElement === left ? left : null
  },
  true
)

window.addEventListener(
  'focusin',
  (event) => {
    const returned = event.target === returning
    returning = null
    if (event.isTrusted && isTextEntry(event.target)) reportTextFocus(returned)
  },
  true
)

// 키보드를 닫은 뒤 이미 선택된 칸을 다시 누르면 focusin이 생기지 않는다. 이때도 키보드가 열리게 따로 알린다.
let pressedWhileFocused = false
window.addEventListener(
  'pointerdown',
  (event) => {
    pressedWhileFocused = event.isTrusted && event.target === document.activeElement
  },
  true
)
window.addEventListener(
  'click',
  (event) => {
    if (pressedWhileFocused && event.isTrusted && isTextEntry(event.target)) reportTextFocus()
    else if (event.isTrusted && !isTextEntry(document.activeElement)) {
      // 입력칸이 아닌 곳을 눌러 입력을 끝냈다.
      ipcRenderer.send('launcher:text-leave')
    }
    pressedWhileFocused = false
  },
  true
)

// 한 줄 입력칸에서 Enter를 누르면 입력이 끝났다고 알린다. 한글을 조합하는 중이거나 여러 줄을 쓰는 칸은 제외한다.
window.addEventListener(
  'keydown',
  (event) => {
    if (event.key !== 'Enter' || event.isComposing || !event.isTrusted) return
    if (event.target instanceof HTMLInputElement && isTextEntry(event.target)) {
      ipcRenderer.send('launcher:text-done')
    }
  },
  true
)

// 런처 키보드가 뜨면 화면이 낮아진다. 쓰던 입력칸이 가려지지 않게 보이는 곳으로 옮긴다.
let lastHeight = window.innerHeight
window.addEventListener('resize', () => {
  const field = document.activeElement
  if (window.innerHeight < lastHeight && isTextEntry(field)) {
    field?.scrollIntoView({ block: 'center' })
  }
  lastHeight = window.innerHeight
})
