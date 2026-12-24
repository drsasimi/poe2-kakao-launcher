import { describe, expect, it } from 'vitest'
import { parseLaunchUrl } from '../launchUrl'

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

  it('preserves the URIError on malformed percent encoding', () => {
    expect(() => parseLaunchUrl('kakaogamesstarter://fake%ZZ')).toThrow(URIError)
  })
})
