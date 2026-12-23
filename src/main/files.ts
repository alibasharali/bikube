import { ipcMain, shell } from 'electron'
import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDirectory } from '../core/directories'
import { editorShell, openFile, type OpenResult } from '../core/editor'
import { insideFolder, listFolder, type FolderListing } from '../core/file-tree'
import { readOnlyGit, spawnRunner } from '../core/git'
import { readChangedLines, readStatus, type FolderStatus } from '../core/git-status'
import type { Settings } from '../core/settings'
import { IPC } from '../shared/api'
import { editorLocation } from './editors'

/** An untracked file's lines; null for one over 1 MB, binary or unreadable. */
async function countFileLines(file: string): Promise<number | null> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 1024 * 1024) return null
    const text = await readFile(file, 'utf8')
    if (text.includes('\0')) return null
    if (text === '') return 0
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  } catch {
    return null
  }
}

/**
 * The side panel's Files tab (#55 D7, D8, D10, D16): lists one folder inside the shown folder, its
 * ignored entries marked by read-only git, and reads the folder's git status. Requests come from the main frame only; the shown
 * folder must be an absolute existing folder, and a path that resolves outside it (`..`, a
 * symlink escaping it) is refused before anything is read or run. Opening a file (D13–D15) runs
 * the editor setting `settings()` holds through the user's login shell, or `shell.openPath`.
 */
export function registerFiles(
  settings: () => Pick<Settings, 'editor' | 'editorCommand' | 'shell'>
): void {
  const git = readOnlyGit(spawnRunner(spawn, process.platform), process.env)
  ipcMain.handle(
    IPC.filesList,
    async (event, folder: unknown, path: unknown): Promise<FolderListing> => {
      if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
        throw new Error(`${IPC.filesList} rejected: untrusted sender`)
      }
      if (typeof folder !== 'string' || !(await isDirectory(folder))) {
        return { ok: false, reason: 'outside' }
      }
      return listFolder(folder, path, { git })
    }
  )
  ipcMain.handle(IPC.filesStatus, async (event, folder: unknown): Promise<FolderStatus> => {
    if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
      throw new Error(`${IPC.filesStatus} rejected: untrusted sender`)
    }
    if (typeof folder !== 'string' || !(await isDirectory(folder))) {
      return { ok: false, reason: 'failed' }
    }
    return readStatus(folder, git, (path) => countFileLines(join(folder, path)))
  })
  // The lines of a file that differ from HEAD, for the editor's marks when it opens from here.
  ipcMain.handle(
    IPC.filesChangedLines,
    async (event, folder: unknown, path: unknown): Promise<number[]> => {
      if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
        throw new Error(`${IPC.filesChangedLines} rejected: untrusted sender`)
      }
      if (typeof folder !== 'string' || typeof path !== 'string') return []
      if (!(await isDirectory(folder))) return []
      // Only a file inside the shown folder: no path above it, no pathspec magic.
      if (!(await insideFolder(folder, path))) return []
      return readChangedLines(folder, path, git).catch(() => [])
    }
  )
  ipcMain.handle(
    IPC.filesOpen,
    async (event, folder: unknown, path: unknown): Promise<OpenResult> => {
      if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
        throw new Error(`${IPC.filesOpen} rejected: untrusted sender`)
      }
      const { editor, editorCommand, shell: shellSetting } = settings()
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(process.env))
        if (value !== undefined) env[key] = value
      return openFile(folder, path, {
        editor,
        editorCommand,
        shell: editorShell(shellSetting, env),
        env,
        ...editorLocation(),
        spawn,
        openPath: (file) => shell.openPath(file)
      })
    }
  )
}
