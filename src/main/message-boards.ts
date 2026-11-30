import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { COMMENT_INVALID, type MessageBoard, type PostResult } from '../core/message-board'
import { isBoardId, MessageBoardStore } from '../core/message-board-store'
import { commentTargets } from '../core/message-board-view'
import type { WorkspaceState } from '../core/workspace-store'
import { IPC } from '../shared/api'
import { appWindow } from './card-windows'

/** The most workspaces one `messages:list` takes. */
const MAX_LISTED = 10_000

/**
 * The development build's way to add a user comment without the view (#85), for a test that
 * must not open it (the view marks the board seen): `__bikubeMessageComment(workspaceId, text,
 * { to, replyTo })` on main's `globalThis`.
 */
const COMMENT_HOOK = '__bikubeMessageComment'

/**
 * Workspaces' message boards (#85 D14) in `<userData>/message-boards`: only the main window's main
 * frame may list, post, read, delete or mark them seen, and every change is pushed to it as
 * `messages:changed`. `flush` at quit writes what the 200 ms delay still holds.
 */
export function registerMessageBoards(savedState: () => WorkspaceState): {
  store: MessageBoardStore
} {
  const store = new MessageBoardStore({
    dir: join(app.getPath('userData'), 'message-boards'),
    fs: {
      mkdirSync,
      chmodSync,
      openSync,
      writeFileSync,
      fsyncSync,
      closeSync,
      renameSync,
      readFileSync,
      rmSync,
      readdirSync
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
  const refuse = (channel: string): never => {
    throw new Error(`${channel} rejected: untrusted sender`)
  }

  store.onChange((workspaceId, board) => {
    const window = appWindow()
    if (!window || window.webContents.isDestroyed()) return
    window.webContents.send(IPC.messagesChanged, workspaceId, board)
  })

  ipcMain.handle(IPC.messagesList, (event, ids: unknown): Record<string, MessageBoard> => {
    if (!fromMainWindow(event)) refuse(IPC.messagesList)
    if (!Array.isArray(ids) || ids.length > MAX_LISTED) return {}
    const boards: Record<string, MessageBoard> = {}
    for (const id of ids) if (isBoardId(id)) boards[id] = store.get(id)
    return boards
  })
  ipcMain.handle(IPC.messagesPost, (event, workspaceId: unknown, draft: unknown) => {
    if (!fromMainWindow(event)) refuse(IPC.messagesPost)
    return store.post(workspaceId as string, draft)
  })
  ipcMain.handle(IPC.messagesPostFiles, (event, workspaceId: unknown, draft: unknown) => {
    if (!fromMainWindow(event)) refuse(IPC.messagesPostFiles)
    return store.postFiles(workspaceId as string, draft)
  })
  ipcMain.handle(IPC.messagesRead, (event, workspaceId: unknown, terminalId: unknown) => {
    if (!fromMainWindow(event)) refuse(IPC.messagesRead)
    return store.read(workspaceId as string, terminalId as string)
  })
  // The view's comment or reply (D10): only for a workspace on the saved board, `to` one of its
  // cards or named shells as saved (the renderer saves every change before it can post).
  ipcMain.handle(IPC.messagesComment, (event, workspaceId: unknown, draft: unknown): PostResult => {
    if (!fromMainWindow(event)) refuse(IPC.messagesComment)
    const workspace = savedState().workspaces.find((w) => w.id === workspaceId)
    if (!workspace) return { ok: false, error: COMMENT_INVALID }
    const targets = commentTargets(workspace).map((t) => t.id)
    return store.postComment(workspace.id, draft, targets)
  })
  ipcMain.on(IPC.messagesDeleteBoard, (event, workspaceId: unknown) => {
    if (fromMainWindow(event)) store.deleteBoard(workspaceId as string)
  })
  // The view's deletes and its lastSeen (D13, D16); the store checks every id.
  ipcMain.on(IPC.messagesDelete, (event, workspaceId: unknown, messageId: unknown) => {
    if (fromMainWindow(event)) store.deleteMessage(workspaceId as string, messageId as string)
  })
  ipcMain.on(IPC.messagesDeleteAuthor, (event, workspaceId: unknown, authorKey: unknown) => {
    if (fromMainWindow(event)) store.deleteAuthor(workspaceId as string, authorKey as string)
  })
  ipcMain.on(IPC.messagesClear, (event, workspaceId: unknown) => {
    if (fromMainWindow(event)) store.clear(workspaceId as string)
  })
  ipcMain.on(IPC.messagesSeen, (event, workspaceId: unknown) => {
    if (fromMainWindow(event)) store.seen(workspaceId as string)
  })
  if (!app.isPackaged) {
    Object.assign(globalThis, {
      [COMMENT_HOOK]: (
        workspaceId: string,
        text: string,
        options?: { to?: string; replyTo?: string }
      ) => store.comment(workspaceId, text, options)
    })
  }
  return { store }
}
