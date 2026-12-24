export function isSteamProton(env: Record<string, string | undefined>): boolean {
  return Boolean(env.STEAM_COMPAT_DATA_PATH)
}

// Proton(게임 모드)에서는 창이 마지막으로 그린 장면이 화면에 나오지 않고 한 장면 전 모습이 남을 때가 있다.
// 그래서 설정이나 종료를 눌러도 검은 화면이 보이고, 한 번 더 눌러야 내용이 나온다.
// 화면이 바뀔 만한 일이 있으면, 다 그려졌을 시점에 같은 장면을 몇 번 더 그려 최신 모습이 나오게 한다.
export const REPAINT_DELAYS_MS: readonly number[] = [120, 350, 1000]
// 누르지 않아도 화면이 바뀌는 경우(늦게 뜬 로그인 오류 문구, 느린 페이지)를 위해 Proton에서는 가끔 한 번씩 더 그린다.
export const IDLE_REPAINT_MS = 1500

export interface Repainter {
  // 이미 예약된 다시 그리기가 있으면 취소하고 지금부터 다시 센다.
  request: () => void
  stop: () => void
}

export function createRepainter(
  paint: () => void,
  delays: readonly number[] = REPAINT_DELAYS_MS
): Repainter {
  let timers: ReturnType<typeof setTimeout>[] = []
  const stop = (): void => {
    timers.forEach((timer) => clearTimeout(timer))
    timers = []
  }
  return {
    request: (): void => {
      stop()
      timers = delays.map((delay) => setTimeout(paint, delay))
    },
    stop
  }
}
