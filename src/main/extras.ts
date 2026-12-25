import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import { ExtrasStore, parseExtras } from '../core/extras-store'
import { IPC } from '../shared/api'

/**
 * The extras Bikube ships (`resources/extras`, packaged beside `bin`), given to each workspace's
 * Claude Code. `extras:apply` (main frame only) takes every workspace's list and answers with why
 * it couldn't be applied, or null.
 */
export function registerExtras(): ExtrasStore {
  const shipped = app.isPackaged
    ? join(process.resourcesPath, 'extras')
    : join(app.getAppPath(), 'resources', 'extras')
  const store = new ExtrasStore(app.getPath('userData'), shipped)
  ipcMain.handle(IPC.extrasApply, (event, value: unknown): string | null => {
    if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('extras:apply rejected: untrusted sender')
    }
    const workspaces = parseExtras(value)
    if (!workspaces) return 'the request was refused'
    try {
      store.apply(workspaces)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  })
  return store
}
