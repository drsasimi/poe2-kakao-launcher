import { app, BrowserWindow, dialog, session } from 'electron'
import * as fs from 'fs'
import { spawn, type ChildProcess } from 'child_process'
import * as path from 'path'
import { parseLaunchUrl } from './launchUrl'
import { loadSettings } from './settings'

const POE2_INSTALL_PATH_CONFIG = 'poe2-install-path.json'
const POE2_DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
const POE2_FAST_SCAN_DRIVE_LETTERS = POE2_DRIVE_LETTERS.filter((drive) => drive !== 'Z')
const POE2_INSTALL_PATH_SUFFIXES = [
  'Kakaogames\\Path of Exile2',
  'kakaogames\\Path of Exile2',
  'Daum Games\\Path of Exile2',
  'Kakao Games\\Path of Exile2'
]
const POE2_FAST_SCAN_CHILD_PATHS = [
  '',
  'Path of Exile2',
  'Kakaogames\\Path of Exile2',
  'kakaogames\\Path of Exile2',
  'Daum Games\\Path of Exile2',
  'Kakao Games\\Path of Exile2'
]

type LaunchState = 'idle' | 'resolving' | 'launching' | 'spawned' | 'failed' | 'cancelled'
let launchState: LaunchState = 'idle'

export function isLaunchActive(): boolean {
  return launchState === 'resolving' || launchState === 'launching' || launchState === 'spawned'
}

type GameRunningListener = (running: boolean) => void
const gameRunningListeners = new Set<GameRunningListener>()

export function onGameRunningChange(listener: GameRunningListener): () => void {
  gameRunningListeners.add(listener)
  return () => gameRunningListeners.delete(listener)
}

function notifyGameRunning(running: boolean): void {
  gameRunningListeners.forEach((listener) => listener(running))
}

class LaunchFailure extends Error {}

const GAME_LAUNCH_FAILURE = '게임 실행에 실패했습니다. 설치 경로를 확인하고 다시 시도해주세요.'
const LAUNCH_REQUEST_FAILURE = '게임을 실행하지 못했습니다. 게임 시작 버튼을 다시 눌러 주세요.'

export interface InstallCandidate {
  installPath: string
  steamItem: string
  displayPath: string
}

export type InstallChoice =
  | { kind: 'candidate'; installPath: string }
  | { kind: 'setup' | 'manual' | 'cancel' }

export type ChooseInstall = (candidates: InstallCandidate[]) => Promise<InstallChoice>

export async function poe2Launch(
  win: BrowserWindow,
  url: string,
  chooseInstall: ChooseInstall
): Promise<void> {
  if (isLaunchActive()) {
    // 설치 파일은 받는 데 오래 걸리므로, 그동안 다시 누르면 기다려 달라고 알린다.
    if (setupDownloading) {
      await dialog.showMessageBox(win, {
        type: 'info',
        title: 'Path of Exile 2',
        message: '설치 파일을 이미 내려받고 있습니다. 잠시만 기다려 주세요.'
      })
    }
    return
  }
  launchState = 'resolving'

  try {
    const { gameCode, gameStatus, execute, token, userCode } = parseLaunchUrl(url)
    // 실행 토큰과 userCode는 로그로 남기지 않는다. 형식이 바뀌면 다른 칸에 들어올 수도 있어 모두 있는지만 기록한다.
    console.log('Game Code:', gameCode ? 'present' : 'missing')
    console.log('Game Status:', gameStatus ? 'present' : 'missing')
    console.log('Execute:', execute ? 'present' : 'missing')
    console.log('Token:', token ? 'present' : 'missing')
    console.log('User Code:', userCode ? 'present' : 'missing')

    const executeKakao64 = 'PathOfExile_x64_KG.exe'
    let client = loadSettings().preferredClient
    const gamePath = await resolvePoe2InstallPath(win, executeKakao64, chooseInstall)
    if (!gamePath) {
      launchState = 'cancelled'
      return
    }

    if (client === 'ask') {
      const response = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: [executeKakao64, `${executeKakao64} (글로벌 버전)`],
        defaultId: 0,
        title: 'Path of Exile 2',
        message: '어떤 클라이언트로 실행할까요?'
      })
      if (response.response === 0) client = 'kakao'
      else if (response.response === 1) client = 'global'
      else {
        launchState = 'cancelled'
        return
      }
    }

    if (client === 'kakao' && (!isLaunchValue(token) || !isLaunchValue(userCode))) {
      throw new LaunchFailure(LAUNCH_REQUEST_FAILURE)
    }

    launchState = 'launching'
    const exe = path.win32.join(gamePath, executeKakao64)
    // 게임 출력은 읽지 않으므로 파이프를 만들지 않는다. 읽지 않는 파이프가 차면 게임이 멈출 수 있다.
    const child =
      client === 'kakao'
        ? spawn(exe, ['--kakao', token, userCode], { cwd: gamePath, stdio: 'ignore' })
        : spawn(exe, { cwd: gamePath, stdio: 'ignore' })
    await observeGameProcess(win, child)
  } catch (error) {
    // 오류 메시지에 실행 주소나 토큰이 섞일 수 있어 종류만 남긴다.
    console.error('Launch failed:', getErrorCode(error))
    await reportLaunchFailure(
      win,
      error instanceof LaunchFailure ? error.message : LAUNCH_REQUEST_FAILURE
    )
  }
}

function observeGameProcess(win: BrowserWindow, child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    let spawned = false
    let finished = false
    child.once('spawn', () => {
      if (finished) return
      spawned = true
      launchState = 'spawned'
      notifyGameRunning(true)
      resolve()
    })
    child.on('error', () => {
      if (finished) return
      finished = true
      if (spawned) {
        notifyGameRunning(false)
        void reportLaunchFailure(win, GAME_LAUNCH_FAILURE)
      } else {
        reject(new LaunchFailure(GAME_LAUNCH_FAILURE))
      }
    })
    child.once('exit', () => {
      if (finished) return
      finished = true
      launchState = 'idle'
      if (spawned) notifyGameRunning(false)
      resolve()
    })
  })
}

async function reportLaunchFailure(win: BrowserWindow, message: string): Promise<void> {
  try {
    if (win.isDestroyed()) return
    await dialog.showMessageBox(win, { type: 'error', title: 'Path of Exile 2', message })
  } catch {
    console.warn('Unable to show launch failure dialog')
  } finally {
    launchState = 'failed'
  }
}

// 실행 인자로 넘길 수 있는 값인지 확인한다. 비어 있거나 제어 문자가 있으면 정상적인 실행 요청이 아니다.
function isLaunchValue(value: string | undefined): value is string {
  // eslint-disable-next-line no-control-regex
  return Boolean(value) && !/[\u0000-\u001f\u007f]/.test(value as string)
}

// 오류 문구에는 실행 인자나 주소가 들어갈 수 있으므로 로그에는 오류 종류만 남긴다.
export function getErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name
}

async function resolvePoe2InstallPath(
  win: BrowserWindow,
  execute: string,
  chooseInstall: ChooseInstall
): Promise<string | null> {
  const gamePath = await findPoe2InstallPath(execute)

  if (gamePath) {
    return gamePath
  }

  const choice = await chooseInstall(await findOtherPrefixInstalls(execute))
  if (choice.kind === 'candidate') {
    if (!(await isPoe2InstallPath(choice.installPath, execute))) {
      throw new LaunchFailure('선택한 실행 파일을 확인할 수 없습니다.')
    }
    await saveCachedPoe2InstallPath(choice.installPath)
    return choice.installPath
  }
  if (choice.kind === 'manual') {
    return selectPoe2InstallPath(win, execute)
  }
  if (choice.kind === 'setup') {
    await poe2Setup(win)
  }

  return null
}

async function findOtherPrefixInstalls(execute: string): Promise<InstallCandidate[]> {
  const compatPath = process.env.STEAM_COMPAT_DATA_PATH
  if (!compatPath || !path.posix.isAbsolute(compatPath)) return []
  const ownPrefix = path.posix.normalize(compatPath)
  const parent = path.posix.dirname(ownPrefix)
  if (path.posix.basename(parent) !== 'compatdata') return []
  const root = path.win32.join('Z:\\', parent)
  const ownItem = path.posix.basename(ownPrefix)
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true })
  } catch {
    return []
  }

  const candidates: InstallCandidate[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    // 저장소를 옮기며 바로가기(symlink)로 바꾼 prefix도 있으므로 실제 파일 확인은 isPoe2InstallPath에 맡긴다.
    const folder = entry.isDirectory() || entry.isSymbolicLink()
    if (!folder || !/^\d+$/.test(entry.name) || entry.name === ownItem) continue
    for (const suffix of POE2_INSTALL_PATH_SUFFIXES) {
      const installPath = path.win32.join(root, entry.name, 'pfx', 'drive_c', suffix)
      const key = installPath.toLowerCase()
      if (seen.has(key) || !(await isPoe2InstallPath(installPath, execute))) continue
      seen.add(key)
      candidates.push({
        installPath,
        steamItem: entry.name,
        displayPath: path.win32.join('C:\\', suffix)
      })
    }
  }
  return candidates
}

async function findPoe2InstallPath(execute: string): Promise<string | null> {
  const cachedInstallPath = await readCachedPoe2InstallPath(execute)
  if (cachedInstallPath) {
    console.log('Found Path of Exile 2 at cached install path:', cachedInstallPath)
    return cachedInstallPath
  }

  for (const installPath of getKnownPoe2InstallPaths()) {
    if (await isPoe2InstallPath(installPath, execute)) {
      console.log('Found Path of Exile 2 at known install path:', installPath)
      await saveCachedPoe2InstallPath(installPath)
      return installPath
    }
  }

  for (const drive of POE2_FAST_SCAN_DRIVE_LETTERS) {
    const driveRoot = getDriveRoot(drive)
    try {
      const entries = await fs.promises.readdir(driveRoot, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue
        }

        const foundPath = await findPoe2InstallPathInFirstLevelDirectory(
          driveRoot,
          entry.name,
          execute
        )
        if (foundPath) {
          console.log(`Found Path of Exile 2 in ${drive}:`, foundPath)
          await saveCachedPoe2InstallPath(foundPath)
          return foundPath
        }
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      console.warn(`Unable to scan ${driveRoot}:`, error)
    }
  }

  console.log('Path of Exile 2 is not installed')
  return null
}

function getKnownPoe2InstallPaths(): string[] {
  return POE2_DRIVE_LETTERS.flatMap((drive) =>
    POE2_INSTALL_PATH_SUFFIXES.map((suffix) => path.win32.join(getDriveRoot(drive), suffix))
  )
}

function getDriveRoot(drive: string): string {
  return `${drive}:\\`
}

async function findPoe2InstallPathInFirstLevelDirectory(
  driveRoot: string,
  directoryName: string,
  execute: string
): Promise<string | null> {
  for (const childPath of POE2_FAST_SCAN_CHILD_PATHS) {
    const installPath = path.win32.join(driveRoot, directoryName, childPath)
    if (await isPoe2InstallPath(installPath, execute)) {
      return installPath
    }
  }

  return null
}

async function isPoe2InstallPath(installPath: string, execute: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(path.win32.join(installPath, execute))).isFile()
  } catch {
    return false
  }
}

async function readCachedPoe2InstallPath(execute: string): Promise<string | null> {
  try {
    const config = JSON.parse(await fs.promises.readFile(getPoe2InstallPathConfigPath(), 'utf-8'))
    if (typeof config.installPath !== 'string') {
      return null
    }

    if (await isPoe2InstallPath(config.installPath, execute)) {
      return config.installPath
    }

    console.warn('Cached Path of Exile 2 install path is invalid:', config.installPath)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null
    }

    console.warn('Unable to read Path of Exile 2 install path config:', error)
  }

  return null
}

async function saveCachedPoe2InstallPath(installPath: string): Promise<void> {
  try {
    const configPath = getPoe2InstallPathConfigPath()
    await fs.promises.mkdir(path.dirname(configPath), { recursive: true })
    await fs.promises.writeFile(configPath, JSON.stringify({ installPath }, null, 2))
    console.log('Saved Path of Exile 2 install path:', installPath)
  } catch (error) {
    console.warn('Unable to save Path of Exile 2 install path config:', error)
  }
}

function getPoe2InstallPathConfigPath(): string {
  return path.join(app.getPath('userData'), POE2_INSTALL_PATH_CONFIG)
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function selectPoe2InstallPath(win: BrowserWindow, execute: string): Promise<string | null> {
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Path of Exile 2 실행 파일', extensions: ['exe'] }],
    title: 'Path of Exile 2 실행 파일 선택',
    buttonLabel: '선택',
    defaultPath: path.win32.join('C:\\Kakaogames\\Path of Exile2', execute)
  })

  const selectedPath = (result.filePaths && result.filePaths[0]) || ''
  if (result.canceled || selectedPath === '') {
    return null
  }

  const selectedFileName = path.win32.basename(selectedPath).toLowerCase()
  if (selectedFileName !== execute.toLowerCase()) {
    throw new LaunchFailure(`${execute} 파일을 선택해주세요.`)
  }

  const installPath = path.win32.dirname(selectedPath)
  if (!(await isPoe2InstallPath(installPath, execute))) {
    throw new LaunchFailure('선택한 실행 파일을 확인할 수 없습니다.')
  }

  await saveCachedPoe2InstallPath(installPath)

  return installPath
}

const SETUP_DIR_PREFIX = 'poe2-setup-'
// 이 시간 동안 받은 양이 늘지 않으면 다운로드를 포기한다.
const SETUP_STALL_MS = 60_000
let setupDownloading = false

// 지난번에 받은 설치 파일을 지운다. 아직 실행 중이라 지우지 못한 폴더는 다음에 지운다.
async function removeOldSetupDirs(tempRoot: string): Promise<void> {
  const entries = await fs.promises.readdir(tempRoot, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    // mkdtemp가 만든 이름(접두사 뒤 6자)의 폴더만 지운다.
    if (!entry.isDirectory() || !/^poe2-setup-[A-Za-z0-9]{6}$/.test(entry.name)) continue
    await fs.promises
      .rm(path.join(tempRoot, entry.name), { recursive: true, force: true })
      .catch(() => undefined)
  }
}

// 홈페이지와 분리된 세션에서 받는다. 같은 세션에서 받으면 그사이 다른 페이지가 시작한 다운로드가
// 설치 파일 대신 저장되고 실행될 수 있다.
function downloadSetup(win: BrowserWindow, url: string, savePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const setupSession = session.fromPartition(`poe2-setup-${Date.now()}`)
    let item: Electron.DownloadItem | undefined
    let received = 0
    let finished = false

    const finish = (error?: Error): void => {
      if (finished) return
      finished = true
      clearTimeout(stallTimer)
      if (!win.isDestroyed()) win.setProgressBar(-1)
      if (error) reject(error)
      else resolve()
    }
    // 서버가 응답하지 않으면 will-download도 오지 않으므로 요청할 때부터 시간을 잰다.
    const onStall = (): void => {
      finish(new Error('설치 파일 서버가 응답하지 않습니다.'))
      item?.cancel()
    }
    let stallTimer = setTimeout(onStall, SETUP_STALL_MS)

    setupSession.on('will-download', (event, downloadItem) => {
      // 이미 포기한 뒤에 늦게 시작된 다운로드는 받지 않는다.
      if (finished) {
        event.preventDefault()
        return
      }
      // 도중에 암호화되지 않은 주소로 넘겨지면 파일이 바뀔 수 있으므로 실행할 파일로 받지 않는다.
      if (!downloadItem.getURLChain().every((link) => link.startsWith('https://'))) {
        event.preventDefault()
        finish(new Error('설치 파일 주소가 안전하지 않습니다.'))
        return
      }
      item = downloadItem
      item.setSavePath(savePath)
      item.on('updated', (_updated, state) => {
        // 연결이 끊기면 done이 오지 않고 이 상태로 멈춰 있으므로 직접 끝낸다.
        if (state === 'interrupted') {
          downloadItem.cancel()
          return
        }
        if (downloadItem.getReceivedBytes() > received) {
          received = downloadItem.getReceivedBytes()
          clearTimeout(stallTimer)
          stallTimer = setTimeout(onStall, SETUP_STALL_MS)
        }
        const total = downloadItem.getTotalBytes()
        if (!win.isDestroyed() && total) win.setProgressBar(received / total)
      })
      item.once('done', (_done, state) => {
        finish(
          state === 'completed'
            ? undefined
            : new Error('설치 파일을 내려받지 못했습니다. 인터넷 연결을 확인해 주세요.')
        )
      })
    })
    setupSession.downloadURL(url)
  })
}

async function poe2Setup(win: BrowserWindow): Promise<void> {
  // 다음 주소에서 클라이언트 설치파일 다운로드
  // https://patch.poe2.kakaogames.com/kg_live/Game/poe2/Install/PathOfExile2_Setup.exe
  const url = 'https://patch.poe2.kakaogames.com/kg_live/Game/poe2/Install/PathOfExile2_Setup.exe'

  // 공용 temp 바로 아래 고정 이름 대신, 매번 새로 만든 전용 폴더에 받는다.
  // 같은 PC의 다른 프로그램이 같은 경로에 파일을 미리 두는 경우를 막는다.
  const tempRoot = app.getPath('temp')
  let targetDir: string | undefined
  setupDownloading = true
  try {
    await fs.promises.mkdir(tempRoot, { recursive: true })
    await removeOldSetupDirs(tempRoot)
    targetDir = await fs.promises.mkdtemp(path.join(tempRoot, SETUP_DIR_PREFIX))
    console.log('Target Directory:', targetDir)
    const setupPath = path.join(targetDir, 'PathOfExile2_Setup.exe')
    await downloadSetup(win, url, setupPath)
    setupDownloading = false

    // 다운로드 완료 후 실행
    console.log('Setup Path:', setupPath)
    await runSetup(win, setupPath)
  } catch (error) {
    console.error('Setup error:', error)
    // 이번에 만든 폴더만 지운다. 지우지 못해도 다음 설치에는 영향이 없다.
    // 취소 직후에는 파일이 아직 열려 있을 수 있어 몇 번 다시 시도한다.
    if (targetDir) {
      await fs.promises
        .rm(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined)
    }

    throw new LaunchFailure(
      '설치 중 오류가 발생했습니다. 다시 시도해주세요\n\n' + getErrorMessage(error)
    )
  } finally {
    setupDownloading = false
  }
}

// 설치 프로그램이 끝날 때까지 기다린다. 그동안 게임 시작을 다시 눌러도 설치가 겹치지 않는다.
async function runSetup(win: BrowserWindow, setupPath: string): Promise<void> {
  const installer = spawn(setupPath)
  let info: Promise<unknown> = Promise.resolve()
  await new Promise<void>((resolve, reject) => {
    installer.once('spawn', () => {
      if (win.isDestroyed()) return
      info = dialog
        .showMessageBox(win, {
          type: 'info',
          title: 'Path of Exile 2',
          message: '설치 프로그램이 표시될것입니다. 설치 완료 후 게임 시작 버튼을 다시 클릭하세요'
        })
        .catch(() => undefined)
    })
    installer.on('error', reject)
    installer.once('exit', () => resolve())
  })
  await info
}

// function poe2ChangeFont(win: BrowserWindow, fontPath: string): void {
//   // 먼저 선택된 경로의 폰트를 C:\\Windows\\Fonts 폴더로 'poe2.ttf' 이름으로 복사
//   fs.copyFile(fontPath, 'C:\\Windows\\Fonts\\poe2.ttf', (error) => {
//     if (error) {
//       console.error('poe2ChangeFont::Copy:: ', error)
//       throw error
//     }

//     // 레지스트리 변경
//     // HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts
//     // "POE2 Launcher Font"="poe2.ttf"

//     const targetDir = app.getPath('temp')
//     console.log('Target Directory:', targetDir)

//     // targetDir 경로가 존재하지 않는 경우 폴더 생성
//     if (!fs.existsSync(targetDir)) {
//       fs.mkdirSync(targetDir, { recursive: true })
//     }

//     // 레지스트리 변경 스크립트 생성
//     const regScript = path.join(targetDir, 'poe2_font.reg')
//     fs.writeFileSync(
//       regScript,
//       'Windows Registry Editor Version 5.00\n\n' +
//         '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts]\n' +
//         '"POE2 Launcher Font"="poe2.ttf"\n\n' +
//         '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\FontSubstitutes]\n' +
//         '"Noto Sans CJK TC"="POE2 Launcher Font"\n' +
//         '"Spoqa Han Sans Neo"="POE2 Launcher Font"\n'
//     )

//     // 레지스트리 변경 스크립트 실행
//     spawn('regedit', ['/s', regScript])

//     // 완료 메시지 출력
//     dialog.showMessageBox(win, {
//       type: 'info',
//       title: 'Path of Exile 2',
//       message: '폰트 변경이 완료되었습니다. 런쳐를 재시작해주세요'
//     })
//   })
// }

// function poe2RestoreFont(win: BrowserWindow) {
//   // 레지스트리 항목 삭제
//   // HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts
//   // "POE2 Launcher Font" 삭제
//   // HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\FontSubstitutes
//   // "Noto Sans CJK TC" 및 "Spoqa Han Sans Neo" 삭제

//   const targetDir = app.getPath('temp')
//   console.log('Target Directory:', targetDir)

//   // targetDir 경로가 존재하지 않는 경우 폴더 생성
//   if (!fs.existsSync(targetDir)) {
//     fs.mkdirSync(targetDir, { recursive: true })
//   }

//   // 레지스트리 변경 스크립트 생성
//   const regScript = path.join(targetDir, 'poe2_font_restore.reg')
//   fs.writeFileSync(
//     regScript,
//     'Windows Registry Editor Version 5.00\n\n' +
//       '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts]\n' +
//       '"POE2 Launcher Font"=-\n\n' +
//       '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\FontSubstitutes]\n' +
//       '"Noto Sans CJK TC"=-\n' +
//       '"Spoqa Han Sans Neo"=-\n'
//   )

//   // 레지스트리 변경 스크립트 실행
//   spawn('regedit', ['/s', regScript])

//   // 완료 메시지 출력
//   dialog.showMessageBox(win, {
//     type: 'info',
//     title: 'Path of Exile 2',
//     message: '폰트 변경이 원복되었습니다. 런쳐를 재시작해주세요'
//   })
// }
