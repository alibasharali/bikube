import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { appThemeArg } from '../core/app-themes'
import { boundedWait } from '../core/bounded-wait'
import { killAtQuit, quitHold } from '../core/quit-hold'
import { longCommandMsArg } from '../core/long-commands'
import { NATIVE_TITLES_ARG, NO_VIEW_PROMPT_ARG } from '../core/view-prompt'
import { NO_REOPEN_PROMPT_ARG } from '../core/reopen-prompt'
import { hostNameArg } from '../core/shell-marks'
import { KILL_GRACE_MS } from '../core/session-manager'
import { IPC } from '../shared/api'
import { boardShellEnvFor, boardSocketPath, registerBoard, sshBoardSockets } from './board'
import { registerAttention } from './attention'
import { allowCardWindows, appWindow, registerCardWindows } from './card-windows'
import { registerClipboard } from './clipboard'
import { registerDirectories } from './directories'
import { registerExtras } from './extras'
import { registerFiles } from './files'
import { registerAgents } from './agents'
import { registerEditors } from './editors'
import { registerAgentSetup } from './agent-setup'
import { registerEditorFiles } from './editor-files'
import { registerDrafts, workspaceIds } from './drafts'
import { registerMessageBoards } from './message-boards'
import { registerReopen } from './reopen'
import { registerLocalFiles } from './local-files'
import { registerArchitecture } from './architecture'
import { registerAgentTab } from './agent-tab'
import { registerClaudeRetention } from './claude-retention'
import { enableGlobalShortcutsPortal, registerGlobalShortcut } from './global-shortcut'
import { registerGit } from './git'
import { registerLinks } from './links'
import { registerPorts } from './ports'
import { installAppMenu } from './menu'
import { registerSettings, type MainSettings } from './settings'
import { cardIds, registerScrollback } from './scrollback'
import { registerTranscripts } from './transcripts'
import { registerState } from './state'
import { registerSync } from './sync'
import { registerTerminals } from './terminals'
import { registerUpdates } from './updates'
import { registerWorktrees } from './worktrees'
import {
  keepWindowState,
  placementOptions,
  restoreWindowMode,
  savedPlacement
} from './window-state'

/**
 * The longest one quit hold waits for the shells to exit (#18 D2) and the sync folder's flush
 * (#26 D5): the kill's grace period + 1 s.
 */
const QUIT_WAIT_MS = KILL_GRACE_MS + 1_000

/** The longest a quit waits for the window's quit saves before stopping the shells (#46 D2). */
const QUIT_SAVE_WAIT_MS = 1_000

/**
 * Smoke tests on macOS run with the window never shown and no Dock icon (`BIKUBE_E2E_HIDDEN=1`, set
 * by `e2e/launch.ts`), so a run doesn't take over the screen; Chromium's throttling of hidden
 * windows is off then, so timers and drawing run as in a shown one. Only the development build
 * the tests launch honours it: a packaged app always shows its window.
 */
const hiddenForTests = !app.isPackaged && process.env['BIKUBE_E2E_HIDDEN'] === '1'

/**
 * The tests' shortened threshold for long command notifications (#45 D7), `BIKUBE_LONG_COMMAND_MS`,
 * passed to the renderer as an argument; only the development build honours it.
 */
const longCommandMs = app.isPackaged ? undefined : process.env['BIKUBE_LONG_COMMAND_MS']

/**
 * Smoke tests launch with no workspace, so the first launch's view prompt would cover every one;
 * `e2e/launch.ts` sets `BIKUBE_E2E_NO_VIEW_PROMPT=1` unless a test asks for it. Development build only.
 */
const noViewPrompt = !app.isPackaged && process.env['BIKUBE_E2E_NO_VIEW_PROMPT'] === '1'
/** Smoke tests read `title` attributes: no hover hints take them over. Development build only. */
const nativeTitles = !app.isPackaged && process.env['BIKUBE_E2E_NATIVE_TITLES'] === '1'

/**
 * Smoke tests restart with Reopen at launch off and never asked, so its one-time prompt (#84 D8)
 * would cover them; `e2e/launch.ts` sets `BIKUBE_E2E_NO_REOPEN_PROMPT=1` unless a test asks for
 * it. Development build only.
 */
const noReopenPrompt = !app.isPackaged && process.env['BIKUBE_E2E_NO_REOPEN_PROMPT'] === '1'

/** The app icon for the development build, which has no bundle of its own (Linux reads it per window). */
const devIcon = join(app.getAppPath(), 'build', 'icon.png')

function createWindow(settings: MainSettings): void {
  // The size and place it was left at (#66 D8), else 1100×720, centred.
  const placement = savedPlacement()
  const mainWindow = new BrowserWindow({
    ...placementOptions(placement),
    show: false,
    title: 'Bikube',
    // The resolved theme's background (#10 D2), so a light launch doesn't flash dark.
    backgroundColor: settings.backgroundColor(),
    ...(!app.isPackaged && process.platform === 'linux' && { icon: devIcon }),
    // Off macOS the default menu bar stays hidden until Alt is pressed; its accelerators still
    // work (#14 D9). macOS keeps its app menu.
    autoHideMenuBar: process.platform !== 'darwin',
    // A click on the window while another app is active also reaches what is under it, such as a
    // split pane, as in other terminals (macOS; elsewhere the first click always does).
    acceptFirstMouse: true,
    // On macOS Bikube draws its own title bar, with the window buttons inset over the sidebar.
    ...(process.platform === 'darwin' && {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 14, y: 13 }
    }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(hiddenForTests && { backgroundThrottling: false }),
      // This machine's host name, which the sandboxed renderer can't read (#45 D8).
      // The App theme, applied before the page's first paint (#64 D7).
      additionalArguments: [
        hostNameArg(hostname()),
        appThemeArg(settings.appTheme()),
        ...(longCommandMs ? [longCommandMsArg(longCommandMs)] : []),
        ...(noViewPrompt ? [NO_VIEW_PROMPT_ARG] : []),
        ...(nativeTitles ? [NATIVE_TITLES_ARG] : []),
        ...(noReopenPrompt ? [NO_REOPEN_PROMPT_ARG] : [])
      ]
    }
  })

  // Its page opens its cards' own windows, and they close with it (#53 D3).
  allowCardWindows(mainWindow, () => settings.backgroundColor(), hiddenForTests)
  keepWindowState(mainWindow)

  mainWindow.on('ready-to-show', () => {
    if (hiddenForTests) return
    restoreWindowMode(mainWindow, placement)
    mainWindow.show()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Smoke tests give each launch its own data directory (#8 D11); the development build otherwise
// uses `bikube-dev`, so it runs beside an installed Bikube. Must be set before ready.
const userDataDir =
  process.env['BIKUBE_USER_DATA_DIR'] ??
  (app.isPackaged ? undefined : join(app.getPath('appData'), 'bikube-dev'))
if (userDataDir) app.setPath('userData', userDataDir)

// A Wayland desktop with the portal can grant the global shortcut (#51 D8); set before ready.
enableGlobalShortcutsPortal()

// One instance per data directory (#8 D12): a second launch hands over to the running one and
// exits before it loads or saves anything.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  startApp()
}

function startApp(): void {
  // Every valid save reaches the sync folder (#13 D4); saves only come once the window is up.
  const state = registerState((saved) => sync.noteBoard(saved))
  // Read before the window exists, so it opens in the saved theme (#10 D6).
  const settings = registerSettings()
  // The sync folder from the settings, read before the window asks for its status (#13 D13).
  const sync = registerSync(state, settings)
  // The window's first board waits for the launch read, bounded (#13 D11, #26 D4).
  state.holdLoad(sync.launched)
  const socketPath = boardSocketPath()
  // Each SSH session's own `board` socket (#25 D2), relaying once `registerBoard` runs.
  const sshBoard = sshBoardSockets(socketPath)
  const extras = registerExtras()
  const boardEnv = boardShellEnvFor(socketPath)
  const terminals = registerTerminals(
    (cardId, workspaceId) => ({ ...boardEnv(cardId), ...extras.shellVars(workspaceId) }),
    sshBoard.sockets,
    () => settings.shell(),
    () => settings.claudeStatus(),
    () => settings.shellIntegration()
  )
  const scrollback = registerScrollback(() => settings.keepOutput())
  // Saves of cards on neither the local board nor the one after the launch read go (#46 D7), and
  // every save goes while Keep output is off, or when it is turned off (D8).
  const localBoard = state.load()
  void sync.launched.then(() =>
    settings.keepOutput()
      ? scrollback.store.prune(cardIds(localBoard, state.load()))
      : scrollback.store.clear()
  )
  settings.onKeepOutputOff(() => scrollback.store.clear())
  // Transcript backups of cards on neither board go too (#80 D10).
  const transcripts = registerTranscripts()
  void sync.launched.then(() => transcripts.prune(cardIds(localBoard, state.load())))
  registerClipboard()
  registerLinks()
  registerPorts()
  registerDirectories()
  registerAttention()
  registerCardWindows(hiddenForTests)
  registerWorktrees()
  registerGit(() => settings.shell())
  registerFiles(() => settings.editor())
  registerAgents(() => settings.shell())
  registerEditors(() => settings.shell())
  registerAgentSetup(() => settings.editor())
  registerEditorFiles()
  // Dirty editor tabs' drafts of workspaces on neither board go (#83 D11).
  const drafts = registerDrafts()
  void sync.launched.then(() => drafts.store.prune(workspaceIds(localBoard, state.load())))
  // Message boards of workspaces on neither board go (#85 D14).
  const messages = registerMessageBoards(() => state.load(), sync)
  void sync.launched.then(() => messages.store.prune(workspaceIds(localBoard, state.load())))
  // Reopen at launch's record (#84 D5), this machine's only.
  registerReopen()
  registerLocalFiles()
  // Architecture diagrams of workspaces on neither board go.
  const architecture = registerArchitecture()
  void sync.launched.then(() => architecture.store.prune(workspaceIds(localBoard, state.load())))
  registerAgentTab()
  registerClaudeRetention()
  const updates = registerUpdates(() => terminals.sessionCount)

  // The app is one local page: a dropped file or link must never replace it and inherit the bridge.
  // `about:blank` never fires `will-navigate`; the preload cancels it (#20).
  app.on('web-contents-created', (_, contents) => {
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  })

  // Pending board, settings and sync folder changes reach the disk, then no PTY process outlives
  // the app (#18 D2): the first quit with live shells, a busy sync folder or queued transcript
  // backups (#80 D9) is held until the shells have exited (SIGHUP, then SIGKILL, #18 D1), the
  // transcript backups are copied (within `QUIT_SAVE_WAIT_MS`) and the sync folder's flush is
  // done, or `QUIT_WAIT_MS` passed (#26 D5). Any later quit flushes again (the window stays live during the
  // hold, so changes can still come in) and SIGKILLs what is left; the second is held once more,
  // at most `QUIT_WAIT_MS`, while the sync folder is still busy, and a third goes through.
  let holds = 0
  /** Whether the sync folder was busy when the quit that went through began (before its flush). */
  let busyAtLastQuit = false
  app.on('before-quit', (event) => {
    // Told before any shell is stopped, so no card moves on its stop at quit (#42 D4) and every
    // running card's output is saved first (#46 D2).
    const quitSaved = scrollback.quitSaved()
    let told = false
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.webContents.isDestroyed()) continue
      window.webContents.send(IPC.appQuitting)
      told = true
    }
    state.flush()
    settings.flush()
    messages.store.flush()
    const syncBusy = sync.busy()
    const synced = sync.flush()
    if (holds > 0) terminals.forceKillAll()
    const hold = quitHold({
      holds,
      liveShells: terminals.sessionCount > 0,
      syncBusy,
      transcriptsBusy: transcripts.busy(),
      unsavedDrafts: drafts.unsaved()
    })
    busyAtLastQuit = syncBusy
    if (!hold.hold) return
    holds++
    event.preventDefault()
    // The transcript backups the renderer sent before `quitSaved` (#80 D9) are copied with async
    // fs: they finish before the shells stop, within the same wait, and a quit with no shell is
    // held for them (and those sent earlier) as well. Dirty editor tabs' drafts (#83 D11) are
    // written as they arrive, before `quitSaved`; a quit with no shell is held for them too.
    const saved = boundedWait(
      (told ? quitSaved : Promise.resolve()).then(() => transcripts.idle()),
      QUIT_SAVE_WAIT_MS
    )
    const done = hold.shells
      ? Promise.all([saved.then(() => terminals.killAll()), synced])
      : Promise.all([saved, synced])
    void boundedWait(done, QUIT_WAIT_MS).then(() => app.quit())
  })

  // Electron emits `quit` after `will-quit` (which closes the `board` sockets). A sync folder still
  // busy here may have a libuv worker blocked in a stalled fs call, which would keep the process
  // (and its single-instance lock) alive forever: main's state and settings are already flushed
  // and every shell killed, so it ends itself (#26 D5). Busy counts only what was queued before
  // that quit's own flush, which does no fs call when nothing was pending.
  app.on('quit', () => {
    // A downloaded update goes in once this process ends; started before any SIGKILL below.
    updates.installAtQuit()
    const syncBusy = busyAtLastQuit && sync.busy()
    if (!killAtQuit({ syncBusy, platform: process.platform })) return
    console.error('sync folder still busy at quit; ending the process')
    process.kill(process.pid, 'SIGKILL')
  })

  // Another launch on the same data directory: bring this one's window forward instead, the main
  // window, never a card window (#53 D3).
  app.on('second-instance', () => {
    if (!app.isReady()) return
    const window = appWindow()
    if (!window) {
      createWindow(settings)
      return
    }
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })

  app.whenReady().then(() => {
    // `board` requests from cards (#9 D5, #25 D2): the sockets are gone again once the app quits.
    const closeBoard = registerBoard(socketPath, terminals, sshBoard)
    app.on('will-quit', closeBoard)
    settings.applyTheme()
    // The saved global shortcut, registered before the window opens (#51 D8).
    registerGlobalShortcut(settings, () => createWindow(settings))
    installAppMenu(() => updates.check())
    if (hiddenForTests) app.dock?.hide()
    // Packaged apps carry the icon in their bundle; the development build shows Electron's otherwise.
    else if (!app.isPackaged) app.dock?.setIcon(devIcon)
    createWindow(settings)
    updates.start()
    app.on('activate', () => {
      if (!appWindow()) createWindow(settings)
    })
  })

  // Quit when all windows are closed, except on macOS (Cmd+Q quits there).
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
