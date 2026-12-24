import type { LauncherState } from '../../preload/index.d'

export type UpdateTone = 'quiet' | 'active' | 'ready' | 'warn'

export interface UpdateView {
  label: string
  // 마지막 확인 시각과 결과. 설정 화면과 박스 툴팁에 쓴다.
  detail: string
  tone: UpdateTone
  // 내려받는 중일 때만 0~100, 아니면 null
  progress: number | null
  action: 'checkUpdate' | 'installUpdate'
  actionLabel: string
  // 적용 버튼만 글자를 함께 보여 준다. 나머지는 아이콘만 쓴다.
  actionText: string | null
  actionDisabled: boolean
}

const plain = (version: string | undefined): string => (version ?? '').replace(/^v/i, '')

const FAILURE_LABEL = {
  network: '인터넷이 연결되어 있지 않습니다.',
  server: '서버가 응답하지 않습니다.',
  other: '업데이트를 확인할 수 없습니다.'
} as const

function defaultTime(at: number): string {
  return new Date(at).toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

export function describeUpdate(
  update: LauncherState['update'],
  appVersion: string,
  formatTime: (at: number) => string = defaultTime
): UpdateView {
  const current = `v${plain(appVersion)}`
  const next = update.version ? `v${plain(update.version)}` : '새 버전'
  const detail =
    update.checkedAt === undefined
      ? '아직 확인하지 않았습니다.'
      : `마지막 확인 ${formatTime(update.checkedAt)} · ${update.lastOk ? '성공' : '실패'}`
  const base = {
    detail,
    progress: null,
    action: 'checkUpdate' as const,
    actionLabel: '업데이트 확인',
    actionText: null,
    actionDisabled: false
  }

  switch (update.phase) {
    case 'off':
      return { ...base, label: `${current} · 업데이트 꺼짐`, tone: 'quiet', actionDisabled: true }
    case 'idle':
      return { ...base, label: `${current} · 업데이트 확인 전`, tone: 'quiet' }
    case 'checking':
      return { ...base, label: '업데이트 준비중..', tone: 'quiet', actionDisabled: true }
    case 'latest':
      return { ...base, label: `${current} · 최신 버전입니다.`, tone: 'quiet' }
    case 'available':
      return { ...base, label: '업데이트 준비중..', tone: 'active', actionDisabled: true }
    case 'downloading': {
      const percent = Math.min(100, Math.max(0, update.percent ?? 0))
      return {
        ...base,
        label: `다운로드 중.. ${percent}%`,
        tone: 'active',
        progress: percent,
        actionDisabled: true
      }
    }
    case 'ready':
      return {
        ...base,
        label: `${next} 업데이트 준비완료`,
        tone: 'ready',
        action: 'installUpdate',
        actionLabel: '업데이트 적용',
        actionText: '적용'
      }
    case 'error':
      return {
        ...base,
        label: FAILURE_LABEL[update.reason ?? 'other'],
        // 시작할 때 자동으로 확인하다 실패한 경우는 흐리게, 직접 누른 확인이 실패한 경우만 붉게 보여 준다.
        tone: update.manual ? 'warn' : 'quiet',
        actionLabel: '다시 확인'
      }
  }
}
