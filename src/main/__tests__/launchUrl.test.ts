import { describe, expect, it } from 'vitest'
import { isLaunchUrl, parseLaunchUrl } from '../launchUrl'

describe('parseLaunchUrl', () => {
  it('parses the five pipe-delimited fields', () => {
    expect(
      parseLaunchUrl('kakaogamesstarter://fakeGame|fakeStatus|fakeExe|fakeToken|fakeUser')
    ).toEqual({
      gameCode: 'fakeGame',
      gameStatus: 'fakeStatus',
      execute: 'fakeExe',
      token: 'fakeToken',
      userCode: 'fakeUser'
    })
  })

  it('decodes before removing the scheme and splitting, including an encoded pipe', () => {
    expect(
      parseLaunchUrl(
        'kakaogamesstarter%3A%2F%2FfakeGame|fakeStatus|fakeExe|fake%2BToken%7CfakeUser|ignored'
      )
    ).toEqual({
      gameCode: 'fakeGame',
      gameStatus: 'fakeStatus',
      execute: 'fakeExe',
      token: 'fake+Token',
      userCode: 'fakeUser'
    })
  })

  it('leaves missing fields undefined and preserves empty fields', () => {
    expect(parseLaunchUrl('kakaogamesstarter://fakeGame||fakeExe')).toEqual({
      gameCode: 'fakeGame',
      gameStatus: '',
      execute: 'fakeExe',
      token: undefined,
      userCode: undefined
    })
  })

  it('accepts the scheme in any letter case', () => {
    expect(
      parseLaunchUrl('KakaoGamesStarter://fakeGame|fakeStatus|fakeExe|fakeToken|fakeUser')
    ).toMatchObject({ gameCode: 'fakeGame', token: 'fakeToken', userCode: 'fakeUser' })
    expect(isLaunchUrl('KAKAOGAMESSTARTER://x')).toBe(true)
  })

  it('uses only the first five fields when the site appends more', () => {
    expect(
      parseLaunchUrl('kakaogamesstarter://g|s|e|fakeToken|fakeUser|extra1|extra2')
    ).toMatchObject({ gameCode: 'g', execute: 'e', token: 'fakeToken', userCode: 'fakeUser' })
  })

  it('removes the scheme only at the start', () => {
    expect(
      parseLaunchUrl('kakaogamesstarter://g|s|e|fake-kakaogamesstarter://-token|fakeUser').token
    ).toBe('fake-kakaogamesstarter://-token')
  })

  it('recognizes only addresses that start with the launch scheme', () => {
    expect(isLaunchUrl('kakaogamesstarter://fake')).toBe(true)
    expect(isLaunchUrl('https://example.invalid/path/kakaogamesstarter://fake')).toBe(false)
    expect(isLaunchUrl(' kakaogamesstarter://fake')).toBe(false)
    expect(isLaunchUrl('kakaogamesstarterx://fake')).toBe(false)
  })

  it('preserves the URIError on malformed percent encoding', () => {
    expect(() => parseLaunchUrl('kakaogamesstarter://fake%ZZ')).toThrow(URIError)
  })
})
