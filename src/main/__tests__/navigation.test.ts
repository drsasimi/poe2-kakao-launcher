import { describe, expect, it, vi } from 'vitest'
import type { Input, WebContents } from 'electron'
import {
  HOME_URL,
  goBackOrHome,
  isKakaoGamesUrl,
  isKakaoPage,
  isReportableLoadFailure,
  isZoomShortcut,
  shortcutFor
} from '../navigation'

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }))

function key(key: string, mods: Partial<Input> = {}): Input {
  return { type: 'keyDown', key, alt: false, control: false, ...mods } as Input
}

describe('isKakaoGamesUrl', () => {
  it.each(['https://pathofexile2.kakaogames.com/main', 'https://kakaogames.com/'])(
    'accepts %s',
    (url) => {
      expect(isKakaoGamesUrl(url)).toBe(true)
    }
  )

  it.each([
    'http://member.kakaogames.com/login',
    'https://kakaogames.com.example.invalid/',
    'https://example.invalid/?next=kakaogames.com',
    'https://examplekakaogames.com/',
    'about:blank',
    'not a url',
    ''
  ])('rejects %s', (url) => {
    expect(isKakaoGamesUrl(url)).toBe(false)
  })
})

describe('isKakaoPage', () => {
  it.each([
    'https://accounts.kakao.com/login',
    'https://pathofexile2.kakaogames.com/main',
    'https://kakaogames.com/'
  ])('accepts %s', (url) => {
    expect(isKakaoPage(url)).toBe(true)
  })

  it.each([
    'http://accounts.kakao.com/login',
    'https://kakao.com.evil.example/',
    'https://evil.example/?next=kakao.com',
    'https://notkakao.com/',
    'about:blank',
    'steam://open/keyboard',
    'not a url',
    ''
  ])('rejects %s', (url) => {
    expect(isKakaoPage(url)).toBe(false)
  })
})

describe('isZoomShortcut', () => {
  it('catches Ctrl zoom keys so the fixed 90% zoom cannot change', () => {
    expect(isZoomShortcut(key('=', { control: true }))).toBe(true)
    expect(isZoomShortcut(key('+', { control: true }))).toBe(true)
    expect(isZoomShortcut(key('-', { control: true }))).toBe(true)
    expect(isZoomShortcut(key('0', { control: true }))).toBe(true)
    expect(isZoomShortcut(key('-'))).toBe(false)
    expect(isZoomShortcut({ ...key('=', { control: true }), type: 'keyUp' } as Input)).toBe(false)
  })
})

describe('goBackOrHome', () => {
  it('prefers navigationHistory when available', () => {
    const history = { canGoBack: vi.fn(() => true), goBack: vi.fn() }
    const contents = { navigationHistory: history, loadURL: vi.fn() } as unknown as WebContents
    goBackOrHome(contents)
    expect(history.goBack).toHaveBeenCalledOnce()
    expect(contents.loadURL).not.toHaveBeenCalled()
  })

  it('falls back to webContents history and goes home when there is nothing to go back to', () => {
    const contents = {
      canGoBack: vi.fn(() => false),
      goBack: vi.fn(),
      loadURL: vi.fn(() => Promise.resolve())
    } as unknown as WebContents
    goBackOrHome(contents)
    expect(contents.goBack).not.toHaveBeenCalled()
    expect(contents.loadURL).toHaveBeenCalledWith(HOME_URL)
  })
})

describe('isReportableLoadFailure', () => {
  it('reports main-frame failures except user-aborted navigations', () => {
    expect(isReportableLoadFailure(-106, true)).toBe(true)
    expect(isReportableLoadFailure(-3, true)).toBe(false)
    expect(isReportableLoadFailure(-106, false)).toBe(false)
  })
})

describe('shortcutFor', () => {
  it.each([
    [key('ArrowLeft', { alt: true }), 'back'],
    [key('BrowserBack'), 'back'],
    [key('Home', { alt: true }), 'home'],
    [key('F5'), 'reload'],
    [key('F6'), 'focusToolbar']
  ])('maps %o to %s', (input, action) => {
    expect(shortcutFor(input)).toBe(action)
  })

  it('ignores plain typing and key-up events', () => {
    expect(shortcutFor(key('ArrowLeft'))).toBeNull()
    expect(shortcutFor(key('a'))).toBeNull()
    expect(shortcutFor({ ...key('F5'), type: 'keyUp' } as Input)).toBeNull()
  })
})
