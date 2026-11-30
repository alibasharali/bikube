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
import { open, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { INVALID_REQUEST } from '../core/board-protocol'
import {
  COMMENT_INVALID,
  emptyMessageBoard,
  type MessageBoard,
  type PostResult
} from '../core/message-board'
import { isBoardId, MessageBoardStore } from '../core/message-board-store'
import { commentTargets } from '../core/message-board-view'
import { MessageSync } from '../core/message-sync'
import type { WorkspaceState } from '../core/workspace-store'
import { IPC } from '../shared/api'
import { appWindow } from './card-windows'
import type { MainSync } from './sync'

/** How often the boards are cleaned while the app runs (D12), besides at each due removal. */
const CLEANUP_MS = 10 * 60_000

/**
 * The tests' shortened expiry (#85 D12, AC14), `BIKUBE_MESSAGES_EXPIRY_MS` in milliseconds; only
 * the development build honours it, a packaged app always keeps 72 h.
 */
function testExpiryMs(): number | undefined {
  if (app.isPackaged) return undefined
  const value = Number(process.env['BIKUBE_MESSAGES_EXPIRY_MS'])
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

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
 * `messages:changed`. `flush` at quit writes what the 200 ms delay still holds. With a Sync folder,
 * `bikube-messages.json` there (D15) is synced on its queue (`MessageSync`): written 200 ms after a
 * change, merged in whenever the folder is read.
 */
export function registerMessageBoards(
  savedState: () => WorkspaceState,
  sync: MainSync
): {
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
    },
    expiryMs: testExpiryMs()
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

  // D15: the synced board's workspaces are main's saved ones once a sync read has applied it.
  const messageSync = new MessageSync({
    // #26 D1: async fs, so a stalled folder never blocks main.
    fs: { readFile, stat, open, rename },
    folder: () => sync.folderPath(),
    enqueue: (operation, fallback) => sync.queue(operation, fallback),
    workspaceIds: () => savedState().workspaces.map((w) => w.id),
    boards: store,
    expiryMs: testExpiryMs()
  })
  sync.attachMessages(messageSync)

  store.onChange((workspaceId, board) => {
    messageSync.noteChange()
    scheduleCleanup()
    const window = appWindow()
    if (!window || window.webContents.isDestroyed()) return
    window.webContents.send(IPC.messagesChanged, workspaceId, board)
  })

  // D12: at launch, on every change (the store expires as it changes a board), every 10 minutes,
  // and when the next removal is due, so a short test expiry needs no 10 minutes.
  let cleanup: ReturnType<typeof setTimeout> | null = null
  const workspaceIds = (): string[] => savedState().workspaces.map((w) => w.id)
  function scheduleCleanup(): void {
    if (cleanup) clearTimeout(cleanup)
    const due = store.nextExpiry()
    const wait = due === undefined ? CLEANUP_MS : Math.min(CLEANUP_MS, due - Date.now())
    cleanup = setTimeout(
      () => {
        cleanup = null
        store.expire(workspaceIds())
        scheduleCleanup()
      },
      Math.max(0, wait)
    )
    cleanup.unref?.()
  }
  store.expire(workspaceIds())
  scheduleCleanup()

  ipcMain.handle(IPC.messagesList, (event, ids: unknown): Record<string, MessageBoard> => {
    if (!fromMainWindow(event)) refuse(IPC.messagesList)
    if (!Array.isArray(ids) || ids.length > MAX_LISTED) return {}
    const boards: Record<string, MessageBoard> = {}
    for (const id of ids) if (isBoardId(id)) boards[id] = store.get(id)
    return boards
  })
  // Posts and reads only for a workspace on the saved board, as comments and clocks (D14).
  const saved = (workspaceId: unknown): boolean =>
    savedState().workspaces.some((w) => w.id === workspaceId)
  ipcMain.handle(IPC.messagesPost, (event, workspaceId: unknown, draft: unknown): PostResult => {
    if (!fromMainWindow(event)) refuse(IPC.messagesPost)
    if (!saved(workspaceId)) return { ok: false, error: INVALID_REQUEST }
    return store.post(workspaceId as string, draft)
  })
  ipcMain.handle(
    IPC.messagesPostFiles,
    (event, workspaceId: unknown, draft: unknown): PostResult => {
      if (!fromMainWindow(event)) refuse(IPC.messagesPostFiles)
      if (!saved(workspaceId)) return { ok: false, error: INVALID_REQUEST }
      return store.postFiles(workspaceId as string, draft)
    }
  )
  ipcMain.handle(IPC.messagesRead, (event, workspaceId: unknown, terminalId: unknown) => {
    if (!fromMainWindow(event)) refuse(IPC.messagesRead)
    if (!saved(workspaceId)) return { board: emptyMessageBoard() }
    return store.read(workspaceId as string, terminalId as string)
  })
  // The view's comment or reply (D10): only for a workspace on the saved board, `to` one of its
  // cards or named shells as saved (the renderer saves every change before it can post).
  ipcMain.handle(IPC.messagesComment, (event, workspaceId: unknown, draft: unknown): PostResult => {
    if (!fromMainWindow(event)) refuse(IPC.messagesComment)
    const workspace = savedState().workspaces.find((w) => w.id === workspaceId)
    if (!workspace) return { ok: false, error: COMMENT_INVALID }
    const targets = commentTargets(workspace).map((t) => t.id)
    const shells = workspace.shells.filter((s) => !s.temporary).map((s) => s.id)
    return store.postComment(workspace.id, draft, targets, shells)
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
  // An author's clock (D11), for a workspace on the saved board; the store checks the change.
  ipcMain.on(
    IPC.messagesClock,
    (event, workspaceId: unknown, authorId: unknown, change: unknown) => {
      if (!fromMainWindow(event) || !saved(workspaceId)) return
      store.setClock(workspaceId as string, authorId as string, change)
    }
  )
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
