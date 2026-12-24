interface ParsedLaunchUrl {
  gameCode: string
  gameStatus: string
  execute: string
  token: string
  userCode: string
}

export function parseLaunchUrl(url: string): ParsedLaunchUrl {
  const unescapedUrl = decodeURIComponent(url).replace('kakaogamesstarter://', '')
  const [gameCode, gameStatus, execute, token, userCode] = unescapedUrl.split('|')

  return { gameCode, gameStatus, execute, token, userCode }
}
