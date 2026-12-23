import { BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import {
  EDIT_MENU,
  FILE_MENU,
  TERMINAL_MENU,
  VIEW_MENU,
  WORKSPACE_MENU,
  type MenuCommand,
  type MenuEntry
} from '../core/app-menu'
import { REPOSITORY, RELEASES_URL } from '../core/updates'
import { IPC } from '../shared/api'
import { appWindow } from './card-windows'

/** Sends `command` to the main window's page, brought forward first: it runs it as a shortcut. */
function send(command: MenuCommand): void {
  const window = appWindow()
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  if (window.isVisible()) window.focus()
  window.webContents.send(IPC.appMenu, command)
}

const built = (entries: MenuEntry[]): MenuItemConstructorOptions[] =>
  entries.map((entry) =>
    entry === 'separator'
      ? { type: 'separator' }
      : 'items' in entry
        ? { label: entry.label, submenu: built(entry.items) }
        : // No accelerator: on macOS one would take the key from the page, where Settings'
          // shortcuts (and its recorder) live.
          { label: entry.label, click: () => send(entry.command) }
  )

/**
 * macOS's application menu: Electron's standard items plus Bikube's own (`app-menu.ts`), each
 * sent to the main window, which runs it as its shortcut or palette row does. Check for
 * Updates… and Settings… are under About. Close Window has no Cmd+W, so Cmd+W reaches the card
 * view as the Close pane shortcut (#31 D6), and Reload has no Cmd+R (and Force Reload is gone),
 * so a shortcut can take them, e.g. Ghostty's `cmd+r` (`keymap.ts`'s fixed shortcuts).
 * Elsewhere the default menu stays as it is (#14 D9); updates are checked from Settings there.
 */
export function installAppMenu(checkForUpdates: () => void): void {
  if (process.platform !== 'darwin') return
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: 'appMenu',
        submenu: [
          { role: 'about' },
          { label: 'Check for Updates…', click: checkForUpdates },
          { type: 'separator' },
          { label: 'Settings…', click: () => send('settings') },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      },
      {
        label: 'File',
        submenu: [
          ...built(FILE_MENU),
          { label: 'Close Window', click: (_item, window) => window?.close() }
        ]
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'pasteAndMatchStyle' },
          { role: 'delete' },
          { role: 'selectAll' },
          { type: 'separator' },
          ...built(EDIT_MENU)
        ]
      },
      {
        label: 'View',
        submenu: [
          ...built(VIEW_MENU),
          { type: 'separator' },
          { label: 'Reload', click: () => BrowserWindow.getFocusedWindow()?.webContents.reload() },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
        ]
      },
      { label: 'Workspace', submenu: built(WORKSPACE_MENU) },
      { label: 'Terminal', submenu: built(TERMINAL_MENU) },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [
          { label: 'Release Notes', click: () => void shell.openExternal(RELEASES_URL) },
          {
            label: 'Report an Issue',
            click: () => void shell.openExternal(`https://github.com/${REPOSITORY}/issues`)
          }
        ]
      }
    ])
  )
}
