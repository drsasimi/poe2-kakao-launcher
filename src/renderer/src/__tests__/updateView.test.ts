import { describe, expect, it } from 'vitest'
import { describeUpdate } from '../updateView'

describe('describeUpdate', () => {
  it('shows the current version and a check action when up to date', () => {
    expect(describeUpdate({ phase: 'latest' }, '0.1.14')).toMatchObject({
      label: 'v0.1.14 · 최신 버전입니다.',
      tone: 'quiet',
      action: 'checkUpdate',
      actionDisabled: false,
      progress: null
    })
  })

  it('does not double the v prefix on either version', () => {
    expect(describeUpdate({ phase: 'idle' }, 'v0.1.14').label).toBe('v0.1.14 · 업데이트 확인 전')
    expect(describeUpdate({ phase: 'ready', version: 'v0.2.0' }, '0.1.14').label).toBe(
      'v0.2.0 업데이트 준비완료'
    )
  })

  it('disables the check while checking or downloading and shows progress', () => {
    expect(describeUpdate({ phase: 'checking' }, '0.1.14')).toMatchObject({
      label: '업데이트 준비중..',
      actionDisabled: true
    })
    expect(describeUpdate({ phase: 'available', version: '0.2.0' }, '0.1.14')).toMatchObject({
      label: '업데이트 준비중..',
      tone: 'active',
      actionDisabled: true,
      progress: null
    })
    expect(
      describeUpdate({ phase: 'downloading', version: '0.2.0', percent: 42 }, '0.1.14')
    ).toMatchObject({
      label: '다운로드 중.. 42%',
      progress: 42,
      actionDisabled: true
    })
  })

  it('clamps a stray progress value into 0-100', () => {
    expect(describeUpdate({ phase: 'downloading', percent: 180 }, '0.1.14').progress).toBe(100)
    expect(describeUpdate({ phase: 'downloading', percent: -5 }, '0.1.14').progress).toBe(0)
    expect(describeUpdate({ phase: 'downloading' }, '0.1.14').progress).toBe(0)
  })

  it('turns the action into a labelled apply button once the update is ready', () => {
    expect(describeUpdate({ phase: 'ready', version: '0.2.0' }, '0.1.14')).toMatchObject({
      tone: 'ready',
      action: 'installUpdate',
      actionLabel: '업데이트 적용',
      actionText: '적용',
      actionDisabled: false
    })
  })

  it('explains a failed check by cause and offers a retry', () => {
    const failed = (
      reason: 'network' | 'server' | 'other',
      manual: boolean
    ): ReturnType<typeof describeUpdate> =>
      describeUpdate({ phase: 'error', reason, manual }, '0.1.14')
    expect(failed('network', true)).toMatchObject({
      label: '인터넷이 연결되어 있지 않습니다.',
      action: 'checkUpdate',
      actionLabel: '다시 확인',
      actionDisabled: false
    })
    expect(failed('server', true).label).toBe('서버가 응답하지 않습니다.')
    expect(failed('other', true).label).toBe('업데이트를 확인할 수 없습니다.')
    expect(describeUpdate({ phase: 'error' }, '0.1.14').label).toBe(
      '업데이트를 확인할 수 없습니다.'
    )
  })

  it('only shows a failure in the warning colour when the user pressed check', () => {
    expect(describeUpdate({ phase: 'error', reason: 'network', manual: true }, '0.1.14').tone).toBe(
      'warn'
    )
    expect(
      describeUpdate({ phase: 'error', reason: 'network', manual: false }, '0.1.14').tone
    ).toBe('quiet')
  })

  it('reports when the last check happened and how it ended', () => {
    const time = (at: number): string => `t${at}`
    expect(describeUpdate({ phase: 'idle' }, '0.1.14', time).detail).toBe(
      '아직 확인하지 않았습니다.'
    )
    expect(
      describeUpdate({ phase: 'latest', checkedAt: 5, lastOk: true }, '0.1.14', time).detail
    ).toBe('마지막 확인 t5 · 성공')
    expect(
      describeUpdate({ phase: 'error', checkedAt: 9, lastOk: false }, '0.1.14', time).detail
    ).toBe('마지막 확인 t9 · 실패')
  })

  it('keeps the check disabled when updates are off', () => {
    expect(describeUpdate({ phase: 'off' }, '0.1.14')).toMatchObject({
      label: 'v0.1.14 · 업데이트 꺼짐',
      actionDisabled: true
    })
  })
})
