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
import { EVENTS_FILE, EVENTS_TICK_MS, validateEventsFile, type EventsFile } from '../core/events'
import { LocalFileStore } from '../core/local-file-store'
import {
  NOTIFICATIONS_FILE,
  validateNotificationsFile,
  type NotificationsFile
} from '../core/notifications'
import { IPC } from '../shared/api'
import { appWindow } from './card-windows'

/**
 * The scheduled events and the notifications, each in its own file in `<userData>`
 * (`bikube-events.json`, `bikube-notifications.json`): this machine's, never in the state file or
 * the Sync folder. Only the main window's main frame may read or save them; each save is checked
 * and written at once, so what the window sends as the app quits is on disk.
 */
export function registerLocalFiles(): void {
  const fs = {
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
  const dir = app.getPath('userData')
  const events = new LocalFileStore<EventsFile>({
    dir,
    file: EVENTS_FILE,
    validate: validateEventsFile,
    fs
  })
  const notifications = new LocalFileStore<NotificationsFile>({
    dir,
    file: NOTIFICATIONS_FILE,
    validate: validateNotificationsFile,
    fs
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
  const trusted = (event: IpcMainInvokeEvent, channel: string): void => {
    if (!fromMainWindow(event)) throw new Error(`${channel} rejected: untrusted sender`)
  }

  ipcMain.handle(IPC.eventsRead, (event): EventsFile => {
    trusted(event, IPC.eventsRead)
    return events.read()
  })
  ipcMain.on(IPC.eventsSave, (event, value: unknown) => {
    if (fromMainWindow(event)) events.save(value)
  })
  // The schedule's clock: the window follows it in its page, where a hidden window's timers are
  // throttled to once a minute; a message from main is not.
  setInterval(() => {
    const main = appWindow()
    if (main && !main.isDestroyed()) main.webContents.send(IPC.eventsTick)
  }, EVENTS_TICK_MS).unref()
  ipcMain.handle(IPC.notificationsRead, (event): NotificationsFile => {
    trusted(event, IPC.notificationsRead)
    return notifications.read()
  })
  ipcMain.on(IPC.notificationsSave, (event, value: unknown) => {
    if (fromMainWindow(event)) notifications.save(value)
  })
}
