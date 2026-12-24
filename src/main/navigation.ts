import type { Event, Input, WebContents } from 'electron'

// 루트(/)는 게임 시작 버튼이 없는 poe2.kakaogames.com 으로 리다이렉트되므로 /main 으로 직접 진입
export const HOME_URL = 'https://pathofexile2.kakaogames.com/main'
// 홈페이지는 CSS 너비 1280px 이하에서 게임 시작 버튼이 없는 모바일 레이아웃으로 바뀐다.
// 스팀덱(1280x800)에서도 PC 레이아웃이 나오도록 90%로 고정한다.
export const ZOOM_FACTOR = 0.9
const ERR_ABORTED = -3
const KAKAO_DOMAINS = ['kakao.com', 'kakaogames.com']

// 팝업은 https 이고 호스트가 kakaogames.com 또는 그 하위 도메인일 때만 연다.
// 주소 문자열에 'kakaogames.com'이 들어 있기만 한 다른 사이트(예: 쿼리 문자열)는 거부한다.
export function isKakaoGamesUrl(raw: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  return (
    parsed.protocol === 'https:' && (host === 'kakaogames.com' || host.endsWith('.kakaogames.com'))
  )
}

// 로그인과 인증 페이지(카카오 계정, 카카오게임즈)인지 확인한다.
export function isKakaoPage(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url)
    if (protocol !== 'https:') return false
    return KAKAO_DOMAINS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
  } catch {
    return false
  }
}

// 런처 창에는 주소창이 없어 사용자가 접속한 곳을 확인할 수 없다. 암호화되지 않은 http 페이지로는 이동하지 못하게 한다.
// 카카오 계정, 본인 확인처럼 kakaogames.com이 아닌 https 페이지로 이동하는 정상 로그인 과정은 막지 않는다.
export function isPlainHttp(url: string): boolean {
  return /^http:/i.test(url)
}

export function blockHttp(contents: WebContents): void {
  const block = (event: Event, url: string): void => {
    if (isPlainHttp(url)) event.preventDefault()
  }
  contents.on('will-navigate', block)
  contents.on('will-redirect', block)
}

export type NavigationAction = 'back' | 'home' | 'reload' | 'focusToolbar'

interface HistoryLike {
  canGoBack(): boolean
  goBack(): void
  clear?(): void
  clearHistory?(): void
}

// Electron 32부터 webContents.goBack 계열이 navigationHistory로 옮겨갔다.
function historyOf(contents: WebContents): HistoryLike {
  const history = (contents as unknown as { navigationHistory?: Partial<HistoryLike> })
    .navigationHistory
  return history && typeof history.canGoBack === 'function' && typeof history.goBack === 'function'
    ? (history as HistoryLike)
    : (contents as unknown as HistoryLike)
}

export function goBackOrHome(contents: WebContents): void {
  const history = historyOf(contents)
  if (history.canGoBack()) {
    history.goBack()
  } else {
    void contents.loadURL(HOME_URL)
  }
}

// 게임 중 비워 둔 about:blank가 기록에 남으면 뒤로 가기가 빈 화면으로 간다.
export function clearBackHistory(contents: WebContents): void {
  const history = historyOf(contents)
  if (typeof history.clear === 'function') history.clear()
  else history.clearHistory?.()
}

// 사용자가 다른 링크를 눌러 이전 로딩이 취소된 경우(ERR_ABORTED)와 하위 프레임 실패는 오류 화면 대상이 아니다.
export function isReportableLoadFailure(errorCode: number, isMainFrame: boolean): boolean {
  return isMainFrame && errorCode !== ERR_ABORTED
}

// Steam Input에서 버튼을 아래 키에 연결하면 터치 없이 조작할 수 있다.
export function shortcutFor(input: Input): NavigationAction | null {
  if (input.type !== 'keyDown') return null
  const key = input.key
  if (key === 'BrowserBack' || (input.alt && key === 'ArrowLeft')) return 'back'
  if (key === 'BrowserHome' || (input.alt && key === 'Home')) return 'home'
  if (key === 'F5' || key === 'BrowserRefresh') return 'reload'
  if (key === 'F6') return 'focusToolbar'
  return null
}

// 배율은 90%로 고정이라 Ctrl+= / Ctrl+- / Ctrl+0 확대·축소를 막는다.
export function isZoomShortcut(input: Input): boolean {
  return input.type === 'keyDown' && input.control && ['=', '+', '-', '0'].includes(input.key)
}
