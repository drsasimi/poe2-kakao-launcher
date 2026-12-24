import {
  WebContentsView,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type Event,
  type Input,
  type InputEvent,
  type IpcMainEvent,
  type Rectangle,
  type WebContents,
  type WindowOpenHandlerResponse
} from 'electron'
import { blockHttp } from './navigation'

export interface PopupHooks {
  // 사이트가 놓이는 영역(툴바 아래). 팝업도 같은 자리에 겹쳐 놓는다.
  area: () => Rectangle
  onTextFocus: (contents: WebContents, event: IpcMainEvent, returned?: unknown) => void
  onTextDone: (contents: WebContents) => void
  // 입력칸이 아닌 곳을 눌렀거나 다른 페이지로 넘어가서 입력칸이 없어졌을 때 부른다.
  onTextLeave: (contents: WebContents) => void
  onInput: (event: Event, input: Input) => void
  // 누르기나 글자 입력처럼 화면이 바뀔 만한 일이 있을 때 부른다.
  onActivity: (event: Event, input: InputEvent) => void
  // 팝업이 포커스를 가져갈 때마다 부른다. 뒤에 가려진 팝업도 주소가 바뀌면 포커스를 가져간다.
  onFocus: (contents: WebContents) => void
  // 팝업 안에서 다시 여는 창을 어떻게 열지 정한다.
  onWindowOpen: (url: string) => WindowOpenHandlerResponse
  // 팝업이 열리거나 닫힐 때마다 부른다.
  onChange: () => void
}

export interface PopupStack {
  // setWindowOpenHandler의 createWindow로 넘긴다. 받은 페이지를 메인 창 안의 화면으로 띄운다.
  open: (options: BrowserWindowConstructorOptions) => WebContents
  count: () => number
  top: () => WebContents | undefined
  closeTop: () => boolean
  closeAll: () => void
  layout: () => void
  setVisible: (visible: boolean) => void
}

// 게임 모드의 화면 프로그램(gamescope)은 메인 창에 딸린 창이 뜨면 그 창만 보여 준다. 그러면 툴바가 사라져
// 터치로 닫거나 키보드를 열 수 없다. 그래서 사이트가 여는 창을 따로 띄우지 않고 툴바 아래에 넣는다.
export function createPopupStack(window: BrowserWindow, hooks: PopupHooks): PopupStack {
  const popups: { contents: WebContents; view: WebContentsView }[] = []
  let visible = true

  // 맨 위 팝업만 보여 준다.
  const sync = (): void =>
    popups.forEach(({ view }, index) => view.setVisible(visible && index === popups.length - 1))

  const closeTop = (): boolean => {
    const popup = popups.pop()
    if (!popup) return false
    // 페이지는 조금 뒤에 닫힌다. 응답이 없는 페이지도 화면을 가리지 않게 먼저 떼어 낸다.
    if (!window.isDestroyed()) window.contentView.removeChildView(popup.view)
    if (!popup.contents.isDestroyed()) popup.contents.close()
    return true
  }

  return {
    open: (options): WebContents => {
      // Electron은 새로 열린 페이지를 options.webContents로 넘기지만 타입에는 빠져 있다.
      const { webContents: contents } = options as { webContents: WebContents }
      // webPreferences를 함께 넘기지 않으면 설정이 초기화돼 preload(입력칸 알림)가 사라진다.
      const view = new WebContentsView({
        webContents: contents,
        webPreferences: options.webPreferences
      })
      // 카카오 로그인 페이지는 배경색을 지정하지 않는다. 어두우면 계정 이름 같은 어두운 글씨가 보이지 않는다.
      view.setBackgroundColor('#ffffff')
      view.setBounds(hooks.area())
      popups.push({ contents, view })
      window.contentView.addChildView(view)
      sync()

      blockHttp(contents)
      contents.ipc.on('launcher:text-focus', (event, returned) =>
        hooks.onTextFocus(contents, event, returned)
      )
      contents.ipc.on('launcher:text-done', () => hooks.onTextDone(contents))
      contents.ipc.on('launcher:text-leave', () => hooks.onTextLeave(contents))
      contents.on('did-navigate', () => hooks.onTextLeave(contents))
      contents.on('before-input-event', hooks.onInput)
      // 다른 회사의 본인 확인 창과 페이지 속 페이지(iframe)에는 preload가 없어 입력이 끝나도 알리지 못한다.
      contents.on('before-input-event', (_event, input) => {
        if (input.type !== 'keyDown' || input.key !== 'Enter' || input.isComposing) return
        if (!options.webPreferences?.preload || contents.focusedFrame?.parent)
          hooks.onTextDone(contents)
      })
      contents.on('input-event', hooks.onActivity)
      contents.on('focus', () => hooks.onFocus(contents))
      // 페이지가 창 크기를 바꾸려 하면 메인 창이 대신 바뀌므로 막는다.
      contents.on('content-bounds-updated', (event) => event.preventDefault())
      contents.setWindowOpenHandler(({ url }) => hooks.onWindowOpen(url))
      contents.once('destroyed', () => {
        const index = popups.findIndex((popup) => popup.contents === contents)
        if (index !== -1) popups.splice(index, 1)
        if (window.isDestroyed()) return
        window.contentView.removeChildView(view)
        sync()
        hooks.onChange()
      })
      hooks.onChange()
      return contents
    },
    count: () => popups.length,
    top: () => popups.at(-1)?.contents,
    closeTop,
    closeAll: (): void => {
      while (closeTop()) {
        // 모든 팝업을 닫는다.
      }
    },
    layout: () => popups.forEach(({ view }) => view.setBounds(hooks.area())),
    setVisible: (next): void => {
      visible = next
      sync()
    }
  }
}
