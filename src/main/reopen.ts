import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type { ReopenRecord } from '../core/reopen-record'
import { ReopenStore } from '../core/reopen-store'
import { IPC } from '../shared/api'
import { appWindow } from './card-windows'

/**
 * Reopen at launch's record (#84 D5) in `<userData>/bikube-session.json`: only the main window's
 * main frame may read, save or delete it. Saves and deletes are written synchronously as they
 * arrive, so the record the window sends at `app:quitting` is on disk before its
 * `scrollback:quitSaved`, which main waits for within `QUIT_SAVE_WAIT_MS` (D6).
 */
export function registerReopen(): ReopenStore {
  const store = new ReopenStore({
    dir: app.getPath('userData'),
    fs: {
      openSync,
      writeFileSync,
      fsyncSync,
      closeSync,
      chmodSync,
      renameSync,
      readFileSync,
      statSync,
      rmSync
    }
  })

  const fromMainWindow = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    const main = appWindow()
    return (
      event.senderFrame !== null &&
      event.senderFrame === event.sender.mainFrame &&
      main !== undefined &&
      event.sender === main.webContents
    )
  }

  ipcMain.handle(IPC.reopenRead, (event): ReopenRecord | null => {
    if (!fromMainWindow(event)) throw new Error(`${IPC.reopenRead} rejected: untrusted sender`)
    return store.read()
  })
  ipcMain.on(IPC.reopenSave, (event, record: unknown) => {
    if (fromMainWindow(event)) store.save(record)
  })
  ipcMain.on(IPC.reopenDelete, (event) => {
    if (fromMainWindow(event)) store.delete()
  })
  return store
}
