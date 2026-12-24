export type GamepadCommand = 'back' | 'home' | 'reload' | 'previous' | 'next' | 'activate'

// 표준(Xbox 배치) 매핑의 버튼 번호. 스팀덱은 Steam Input을 거쳐 이 배치로 보인다.
const BUTTON_COMMANDS: ReadonlyArray<readonly [number, GamepadCommand]> = [
  [0, 'activate'],
  [1, 'back'],
  [3, 'home'],
  [8, 'reload'],
  [12, 'previous'],
  [14, 'previous'],
  [13, 'next'],
  [15, 'next']
]

const POLL_MS = 50

export function newlyPressed(
  previous: readonly boolean[],
  current: readonly boolean[]
): GamepadCommand[] {
  return BUTTON_COMMANDS.filter(([index]) => current[index] && !previous[index]).map(
    ([, command]) => command
  )
}

/** 활성화된 동안에만 게임패드를 읽는다. 반환값으로 읽기를 켜고 끈다. */
export function watchGamepads(
  onCommand: (command: GamepadCommand) => void
): (active: boolean) => void {
  const previous = new Map<number, boolean[]>()
  let timer: ReturnType<typeof setInterval> | undefined

  const poll = (): void => {
    for (const pad of navigator.getGamepads()) {
      if (!pad || pad.mapping !== 'standard') continue
      const current = pad.buttons.map((button) => button.pressed)
      for (const command of newlyPressed(previous.get(pad.index) ?? [], current)) onCommand(command)
      previous.set(pad.index, current)
    }
  }

  return (active) => {
    if (active && timer === undefined) {
      timer = setInterval(poll, POLL_MS)
    } else if (!active && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
}
