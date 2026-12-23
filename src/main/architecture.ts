import { app, ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isBranchName } from '../core/architecture'
import type {
  ArchitectureSnapshot,
  BranchChanges,
  ArchitectureStatus,
  ChangelogNarrative
} from '../core/architecture'
import {
  ArchitectureStore,
  type CommandOutput,
  type PublishResult
} from '../core/architecture-store'
import { readOnlyGit, spawnRunner } from '../core/git'
import { RUN_SETTINGS_FILE, systemClaudeSettings } from '../core/system-workflows'
import { IPC, type ArchitectureInfo, type ArchitecturePrepared } from '../shared/api'
import { claudeSettingsPath } from './board'
import { appWindow } from './card-windows'

/** The bundled Archify plugin folder (`resources/archify`), dev and packaged. */
export function archifyDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'archify')
    : join(app.getAppPath(), 'resources', 'archify')
}

const ARCHIFY_TIMEOUT_MS = 60_000

/** Archify's CLI run with Bikube's own executable as Node (no shell), its update checks off. */
function runArchify(args: string[], cwd: string): Promise<CommandOutput> {
  const cli = join(archifyDir(), 'skills', 'archify', 'bin', 'archify.mjs')
  return new Promise((done) => {
    execFile(
      process.execPath,
      [cli, ...args],
      {
        cwd,
        timeout: ARCHIFY_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          ARCHIFY_UPDATE_CHECK_DISABLED: '1',
          ARCHIFY_UPDATE_NOTICE_DISABLED: '1'
        }
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
        done({ code, stdout, stderr })
      }
    )
  })
}

const fromMainWindow = (event: IpcMainInvokeEvent | IpcMainEvent, channel: string): void => {
  const frame = event.senderFrame
  if (
    frame === null ||
    frame !== event.sender.mainFrame ||
    event.sender !== appWindow()?.webContents
  ) {
    throw new Error(`${channel} rejected: untrusted sender`)
  }
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200

async function isFolder(value: unknown): Promise<boolean> {
  if (typeof value !== 'string' || !isAbsolute(value)) return false
  return stat(value).then(
    (s) => s.isDirectory(),
    () => false
  )
}

/**
 * Each workspace's architecture diagram, in `<userData>/architecture` (this machine's, never in
 * the state or sync file): only the main window's main frame may ask, a workspace is named by its
 * id and its folder must be an absolute existing directory. Main alone reads the run's work
 * folder, runs Archify and git, and writes; the page is told of every change.
 */
export function registerArchitecture(): { store: ArchitectureStore } {
  const root = join(app.getPath('userData'), 'architecture')
  const git = readOnlyGit(spawnRunner(spawn, process.platform), process.env)
  const store = new ArchitectureStore({ root, archify: runArchify, git })
  const changed = (workspaceId: string): void => {
    const window = appWindow()
    if (window && !window.isDestroyed())
      window.webContents.send(IPC.architectureChanged, workspaceId)
  }
  ipcMain.handle(IPC.architectureInfo, (event): ArchitectureInfo => {
    fromMainWindow(event, IPC.architectureInfo)
    return { root, archify: archifyDir() }
  })
  ipcMain.handle(
    IPC.architectureRead,
    async (event, workspaceId: unknown): Promise<ArchitectureSnapshot | null> => {
      fromMainWindow(event, IPC.architectureRead)
      return isId(workspaceId) ? store.read(workspaceId) : null
    }
  )
  ipcMain.handle(
    IPC.architectureStatus,
    async (
      event,
      workspaceId: unknown,
      folder: unknown,
      branch: unknown
    ): Promise<ArchitectureStatus> => {
      fromMainWindow(event, IPC.architectureStatus)
      if (!isId(workspaceId) || !(await isFolder(folder))) {
        return { exists: false, updatedAt: null, behind: null, changedFiles: null }
      }
      return store.status(workspaceId, folder as string, isBranchName(branch) ? branch : null)
    }
  )
  ipcMain.handle(
    IPC.architecturePrepare,
    async (
      event,
      workspaceId: unknown,
      folder: unknown,
      branch: unknown
    ): Promise<ArchitecturePrepared> => {
      fromMainWindow(event, IPC.architecturePrepare)
      if (!isId(workspaceId) || !(await isFolder(folder))) {
        return { ok: false, error: 'The workspace folder was not found' }
      }
      try {
        const run = await store.prepareRun(
          workspaceId,
          folder as string,
          isBranchName(branch) ? branch : null
        )
        // The run's own settings: Bikube's hooks and the permissions this job needs, no more.
        const base: unknown = JSON.parse(await readFile(claudeSettingsPath(), 'utf8'))
        const settings = join(store.dir(workspaceId), RUN_SETTINGS_FILE)
        await writeFile(
          settings,
          `${JSON.stringify(
            systemClaudeSettings(
              'architecture',
              base,
              { work: run.work, archify: archifyDir(), folder: run.project },
              folder as string
            ),
            null,
            2
          )}\n`,
          { mode: 0o600 }
        )
        return { ok: true, run, settings }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  )
  ipcMain.handle(
    IPC.architecturePublish,
    async (event, workspaceId: unknown, folder: unknown): Promise<PublishResult> => {
      fromMainWindow(event, IPC.architecturePublish)
      if (!isId(workspaceId) || !(await isFolder(folder))) {
        return { ok: false, error: 'board: the workspace folder was not found' }
      }
      const result = await store
        .publish(workspaceId, folder as string)
        .catch((error: unknown): PublishResult => ({
          ok: false,
          error: `board: couldn't publish: ${error instanceof Error ? error.message : String(error)}`
        }))
      if (result.ok) changed(workspaceId)
      return result
    }
  )
  ipcMain.handle(
    IPC.architectureSaveChangelog,
    async (event, workspaceId: unknown, key: unknown): Promise<PublishResult> => {
      fromMainWindow(event, IPC.architectureSaveChangelog)
      if (!isId(workspaceId) || typeof key !== 'string') {
        return { ok: false, error: 'board: invalid request' }
      }
      const result = await store
        .saveChangelog(workspaceId, key)
        .catch((error: unknown): PublishResult => ({
          ok: false,
          error: `board: couldn't save: ${error instanceof Error ? error.message : String(error)}`
        }))
      if (result.ok) changed(workspaceId)
      return result
    }
  )
  ipcMain.handle(
    IPC.architectureReadChangelog,
    async (event, workspaceId: unknown, key: unknown): Promise<ChangelogNarrative | null> => {
      fromMainWindow(event, IPC.architectureReadChangelog)
      return isId(workspaceId) && typeof key === 'string'
        ? store.readChangelog(workspaceId, key)
        : null
    }
  )
  // What the checked-out branch changed against the default branch: read-only git in the folder.
  ipcMain.handle(
    IPC.architectureBranchChanges,
    async (event, folder: unknown, branch: unknown): Promise<BranchChanges | null> => {
      fromMainWindow(event, IPC.architectureBranchChanges)
      if (!(await isFolder(folder))) return null
      return store
        .branchChanges(folder as string, isBranchName(branch) ? branch : null)
        .catch(() => null)
    }
  )
  ipcMain.handle(
    IPC.architectureBranchLines,
    async (event, folder: unknown, path: unknown, branch: unknown): Promise<number[]> => {
      fromMainWindow(event, IPC.architectureBranchLines)
      if (!(await isFolder(folder)) || typeof path !== 'string') return []
      return store
        .branchFileLines(folder as string, path, isBranchName(branch) ? branch : null)
        .catch(() => [])
    }
  )
  // Archify's own page, in the system browser: only the file main rendered itself.
  ipcMain.handle(
    IPC.architectureOpenHtml,
    async (event, workspaceId: unknown): Promise<boolean> => {
      fromMainWindow(event, IPC.architectureOpenHtml)
      const path = isId(workspaceId) ? await store.htmlPath(workspaceId) : null
      if (!path) return false
      return (await shell.openPath(path)) === ''
    }
  )
  ipcMain.on(IPC.architectureRemove, (event, workspaceId: unknown) => {
    fromMainWindow(event, IPC.architectureRemove)
    if (isId(workspaceId)) void store.remove(workspaceId).then(() => changed(workspaceId))
  })
  return { store }
}
