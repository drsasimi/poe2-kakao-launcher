interface ParsedLaunchUrl {
  gameCode: string
  gameStatus: string
  execute: string
  token: string
  userCode: string
}

const LAUNCH_SCHEME = /^kakaogamesstarter:\/\//i

// 카카오가 스킴 표기(대소문자)를 바꿔도 같은 요청으로 인식한다.
export function isLaunchUrl(url: string): boolean {
  return LAUNCH_SCHEME.test(url)
}

// 필드 순서와 디코딩 후 분리는 그대로 두고, 뒤에 필드가 더 붙어도 앞의 다섯 개만 쓴다.
export function parseLaunchUrl(url: string): ParsedLaunchUrl {
  const unescapedUrl = decodeURIComponent(url).replace(LAUNCH_SCHEME, '')
  const [gameCode, gameStatus, execute, token, userCode] = unescapedUrl.split('|')

  return { gameCode, gameStatus, execute, token, userCode }
}
