import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { watch, type FSWatcher } from 'node:fs'
import { open, readFile, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isDirectory } from '../core/directories'
import { isSyncFolderPath } from '../core/settings'
import { boundedWait } from '../core/bounded-wait'
import { applySyncBoard } from '../core/sync-apply'
import { SyncFolder } from '../core/sync-folder'
import type { SyncStatus } from '../core/sync-status'
import { withBoard, type Workspace, type WorkspaceState } from '../core/workspace-store'
import { IPC, type SyncFolderResult } from '../shared/api'
import type { MainSettings } from './settings'
import type { MainState } from './state'

export interface MainSync {
  /** A valid `state:save`: written to the sync file when its board changed (#13 D4). */
  noteBoard(state: WorkspaceState): void
  /**
   * Stops watching the folder and writes a pending board now (before quit), resolving once the
   * sync folder's queue is empty (#26 D5).
   */
  flush(): Promise<void>
  /** Whether a board is pending or a sync operation is queued or running (#26 D5's quit hold). */
  busy(): boolean
  /**
   * Settles once the launch read has applied its board, or `SYNC_LAUNCH_WAIT_MS` after launch,
   * whichever comes first (#26 D4); the window's first `state:load` waits for it.
   */
  launched: Promise<void>
  /** Runs `operation` on the sync folder's queue (#26 D2); never rejects. */
  queue<T>(operation: () => Promise<T>, fallback: T): Promise<T>
  /** The folder in use, or null while sync is off. */
  folderPath(): string | null
  /**
   * The message boards' file (#85 D15): synced whenever the folder is read (its watch, the retry,
   * a window's focus, a folder set, the launch read), flushed first at quit and counted in `busy`.
   */
  attachMessages(messages: SyncedMessages): void
}

/** What `MainSync` drives of the message boards' file (#85 D15, `MessageSync`). */
export interface SyncedMessages {
  sync(): Promise<void>
  flush(): Promise<void>
  busy(): boolean
}

/**
 * The longest the window's first `state:load` waits for the launch read (#26 D4): a folder that
 * answers within it opens the window on the synced board (#13 D11); a later read applies its board
 * as any read does.
 */
export const SYNC_LAUNCH_WAIT_MS = 1000

/** Folder events come in bursts (a temp file, then a rename): read once they settle. */
const WATCH_SETTLE_MS = 100

/**
 * While the folder is unavailable (#13 D12) it can't be watched, so main checks for it this often
 * (one read of the file) to notice it coming back, and the watch is set up again then.
 */
const UNAVAILABLE_RETRY_MS = 2000

/**
 * The sync folder (#13 D1, D4, D9, D10, D11, D13, D14): reads the folder from the settings at once
 * and applies its board to main's state once read (the window's first load waits for it, at most
 * `SYNC_LAUNCH_WAIT_MS`, #26 D4, so the window opens on the synced board), reads it again whenever
 * the folder changes or a window gains focus, writes the board from every save, and serves the
 * `sync:*` channels to a window's own top-level page only.
 */
export function registerSync(state: MainState, settings: MainSettings): MainSync {
  // D15: a test can give each instance its own home, which D5 maps to `~`.
  const home = process.env['BIKUBE_HOME_DIR'] || homedir()
  const sync = new SyncFolder({
    // #26 D1: async fs, so a stalled folder never blocks main.
    fs: { readFile, stat, open, rename },
    home,
    onStatus: (status) => {
      followStatus(status.kind)
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IPC.syncStatusChanged, status)
      }
    },
    // D7, D12: a pending write that found a newer board in the file applies it instead.
    onBoard: (incoming) => apply(incoming)
  })
  /**
   * A board read from the folder (D7): main's state takes it at once with no card running (what a
   * window not yet listening loads), and every window gets it to apply keeping its running cards
   * (D8), saving the result as any change.
   */
  const apply = (incoming: Workspace[]): void => {
    const local = state.load()
    state.set(
      withBoard(
        local,
        applySyncBoard(incoming, local.workspaces, () => false)
      )
    )
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IPC.syncBoard, incoming)
    }
  }

  // D11: the folder's contents are watched (sync tools replace the file by renaming it).
  let watcher: FSWatcher | null = null
  let settle: ReturnType<typeof setTimeout> | null = null
  /** Applies what a queued operation (#26 D2) hands over once it resolves; it never rejects. */
  const applyWhenRead = (read: Promise<Workspace[] | null>): Promise<void> =>
    read
      .then((incoming) => {
        if (incoming !== null) apply(incoming)
      })
      .catch((err: unknown) => console.error(`sync board not applied: ${String(err)}`))
  let messages: SyncedMessages | null = null
  const readNow = (): void => {
    void applyWhenRead(sync.read())
    void messages?.sync()
  }
  const unwatch = (): void => {
    watcher?.close()
    watcher = null
    if (settle !== null) clearTimeout(settle)
    settle = null
  }
  const watchFolder = (folder: string | null): void => {
    unwatch()
    if (folder === null || stopped) return
    try {
      const w = watch(folder, () => {
        if (settle !== null) clearTimeout(settle)
        settle = setTimeout(() => {
          settle = null
          readNow()
        }, WATCH_SETTLE_MS)
      })
      w.on('error', (err) => {
        console.error(`sync folder not watched: ${String(err)}`)
        if (watcher === w) unwatch()
      })
      watcher = w
    } catch (err) {
      console.error(`sync folder not watched: ${String(err)}`)
    }
  }

  /**
   * D12: while the folder is unavailable its watch is dropped (a removed folder's watch is dead)
   * and the folder is retried every `UNAVAILABLE_RETRY_MS`; once it is back it is watched again.
   */
  let retry: ReturnType<typeof setInterval> | null = null
  /** Set by quit's flush (#26 D6): the folder is no longer watched or retried after it. */
  let stopped = false
  const stopRetry = (): void => {
    if (retry !== null) clearInterval(retry)
    retry = null
  }
  const followStatus = (kind: SyncStatus['kind']): void => {
    if (stopped) return
    if (kind === 'unavailable') {
      unwatch()
      if (retry === null) retry = setInterval(readNow, UNAVAILABLE_RETRY_MS)
      return
    }
    stopRetry()
    if (kind !== 'off' && watcher === null) watchFolder(sync.folderPath())
  }

  // A launch read that finishes after `SYNC_LAUNCH_WAIT_MS` still applies its board (#26 D4).
  const launchApplied = applyWhenRead(sync.start(settings.syncFolder(), state.load())).then(() => {
    if (watcher === null) watchFolder(sync.folderPath())
    void messages?.sync()
  })
  app.on('browser-window-focus', readNow)

  const fromMainFrame = (event: IpcMainInvokeEvent): boolean =>
    event.senderFrame !== null && event.senderFrame === event.sender.mainFrame

  /**
   * Joins the boards, handing a joined board to `sender`, and keeps `folder` in the settings once
   * the queued set-folder operation has finished (#26 D6): one that never runs (stuck behind a
   * stalled old folder at quit) leaves the old folder in the settings.
   */
  const applyFolder = async (folder: string | null, sender: WebContents): Promise<void> => {
    const joined = await sync.setFolder(folder, state.load())
    settings.setSyncFolder(folder)
    watchFolder(sync.folderPath())
    if (joined !== null && !sender.isDestroyed()) sender.send(IPC.syncBoard, joined)
    void messages?.sync()
  }

  const setFolder = async (path: unknown, sender: WebContents): Promise<SyncFolderResult> => {
    if (path === null) {
      await applyFolder(null, sender)
      return { ok: true }
    }
    // The settings file's own check (D10), so a folder kept now is still accepted at next launch.
    if (!isSyncFolderPath(path) || !(await isDirectory(path))) {
      return { ok: false, reason: 'not found' }
    }
    await applyFolder(path, sender)
    return { ok: true }
  }

  ipcMain.handle(IPC.syncStatus, async (event) => {
    if (!fromMainFrame(event)) throw new Error('sync:status rejected: untrusted sender')
    return sync.status()
  })
  ipcMain.handle(IPC.syncSetFolder, async (event, path: unknown) => {
    if (!fromMainFrame(event)) throw new Error('sync:setFolder rejected: untrusted sender')
    return setFolder(path, event.sender)
  })
  ipcMain.handle(IPC.syncPickFolder, async (event) => {
    if (!fromMainFrame(event)) throw new Error('sync:pickFolder rejected: untrusted sender')
    const options = {
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
    }
    const parent = BrowserWindow.fromWebContents(event.sender)
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { ok: true }
    return setFolder(result.filePaths[0], event.sender)
  })

  return {
    noteBoard: (next) => sync.noteBoard(next),
    flush: () => {
      stopped = true
      stopRetry()
      unwatch()
      // The message boards' pending change is queued first, so the folder's flush waits for it.
      void messages?.flush()
      return sync.flush()
    },
    busy: () => sync.busy() || (messages?.busy() ?? false),
    launched: boundedWait(launchApplied, SYNC_LAUNCH_WAIT_MS),
    queue: (operation, fallback) => sync.queue(operation, fallback),
    folderPath: () => sync.folderPath(),
    attachMessages: (attached) => {
      messages = attached
    }
  }
}
