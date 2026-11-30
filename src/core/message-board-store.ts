/**
 * Main's message boards on this machine (#85 D14): one file per workspace in
 * `<userData>/message-boards`, named by the sha256 of its workspace id, the folder 0700 and each
 * file 0600, written to a temporary file and renamed 200 ms after the last change (and at quit,
 * `flush`). Never in the state file or the Sync folder's board. Plain TS with an injected fs, so
 * Vitest drives it; synchronous, as the drafts' store, so a flush at quit is on disk at once.
 */
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { INVALID_REQUEST } from './board-protocol'
import {
  addMessage,
  checkComment,
  clearMessages,
  COMMENT_INVALID,
  deleteAuthorMessages,
  deleteMessage,
  emptyMessageBoard,
  expireBoard,
  filesMessageOf,
  markRead,
  markSeen,
  MESSAGES_EXPIRY_MS,
  newMessage,
  nextExpiry,
  nextStamp,
  parseAuthorClockChange,
  parseMessageBoard,
  parseFilesDraft,
  parseMessageDraft,
  rollFilesMessage,
  setAuthorClock,
  userComment,
  type BoardMessage,
  type MessageBoard,
  type PostResult
} from './message-board'
import { mergeSynced, sameSynced, syncedPart, type SyncedBoard } from './message-sync-file'

/** The synchronous fs calls the store needs (a subset of `node:fs`). */
export interface MessageBoardFs {
  mkdirSync(path: string, options: { recursive: true; mode: number }): unknown
  chmodSync(path: string, mode: number): void
  openSync(path: string, flags: 'w', mode: number): number
  writeFileSync(fd: number, data: string, encoding: 'utf8'): void
  fsyncSync(fd: number): void
  closeSync(fd: number): void
  renameSync(from: string, to: string): void
  readFileSync(path: string, encoding: 'utf8'): string
  rmSync(path: string, options: { force: true }): void
  readdirSync(path: string): string[]
}

export interface MessageBoardStoreOptions {
  /** `<userData>/message-boards`, created on the first write. */
  dir: string
  fs: MessageBoardFs
  now?: () => number
  newId?: () => string
  log?: (message: string) => void
  /** How long after the last change a board is written (D14: 200 ms). */
  writeDelayMs?: number
  /** How long done and gone authors' messages stay (D12: 72 h; shorter in the tests). */
  expiryMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

/** The longest workspace or terminal id the store takes. */
const MAX_ID_LENGTH = 200

export const isBoardId = (id: unknown): id is string =>
  typeof id === 'string' &&
  id.length > 0 &&
  id.length <= MAX_ID_LENGTH &&
  !id.includes('\n') &&
  !id.includes('\0')

/** An author's key as Delete all names it: an author's id, or '' for the user (D13). */
const isAuthorKey = (key: unknown): key is string => key === '' || isBoardId(key)

/** A board file's name: the sha256 of its workspace id, hex, with `.json`. */
export function boardFileName(workspaceId: string): string {
  return `${createHash('sha256').update(workspaceId).digest('hex')}.json`
}

export class MessageBoardStore {
  private readonly boards = new Map<string, MessageBoard>()
  private readonly unsaved = new Set<string>()
  /**
   * Workspaces whose board was deleted this run (D13): main may not have saved the state without
   * them yet, so nothing (a sync read above all) may bring their board back.
   */
  private readonly deletedIds = new Set<string>()
  private readonly listeners = new Set<(workspaceId: string, board: MessageBoard) => void>()
  private timer: unknown = null

  constructor(private readonly options: MessageBoardStoreOptions) {}

  /** The workspace's board: read from its file the first time, empty when there is none. */
  get(workspaceId: string): MessageBoard {
    const kept = this.boards.get(workspaceId)
    if (kept) return kept
    const board = this.load(workspaceId) ?? emptyMessageBoard()
    this.boards.set(workspaceId, board)
    return board
  }

  /** Called with the workspace and its board after every change. */
  onChange(listener: (workspaceId: string, board: MessageBoard) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Adds a post from a terminal (D5) as the renderer sent it; a malformed one is refused. */
  post(workspaceId: string, value: unknown): PostResult {
    const draft = parseMessageDraft(value)
    if (!isBoardId(workspaceId) || !draft) return { ok: false, error: INVALID_REQUEST }
    const board = this.get(workspaceId)
    const message = newMessage(workspaceId, this.newId(), nextStamp(board, this.now()), draft)
    this.set(workspaceId, addMessage(board, message))
    return { ok: true, message }
  }

  /**
   * A terminal's changed files (D6): its one `files` message added or rolled over; a report that
   * lists what it already does changes nothing. A malformed one is refused.
   */
  postFiles(workspaceId: string, value: unknown): PostResult {
    const draft = parseFilesDraft(value)
    if (!isBoardId(workspaceId) || !draft || draft.author.id === undefined) {
      return { ok: false, error: INVALID_REQUEST }
    }
    const board = this.get(workspaceId)
    const existing = filesMessageOf(board, draft.author.id)
    const at = nextStamp(board, this.now())
    const id = existing?.id ?? this.newId()
    const message = rollFilesMessage(existing, workspaceId, id, at, draft)
    if (!message) return { ok: true, message: existing! }
    this.set(workspaceId, addMessage(board, message))
    return { ok: true, message }
  }

  /** Adds a user comment (D10); null, changing nothing, for an empty or too long text. */
  comment(
    workspaceId: string,
    text: string,
    options: { to?: string; toShell?: boolean; replyTo?: string } = {}
  ): BoardMessage | null {
    if (!isBoardId(workspaceId)) return null
    const board = this.get(workspaceId)
    const message = userComment(
      workspaceId,
      this.newId(),
      nextStamp(board, this.now()),
      text,
      options
    )
    if (!message) return null
    this.set(workspaceId, addMessage(board, message))
    return message
  }

  /**
   * The view's comment or reply (D10), checked by `checkComment` against the board and `targets`,
   * the workspace's cards and named shells; a refused one changes nothing. A comment to one of
   * `shells` is marked so, as it goes 72 h after it is posted (D12).
   */
  postComment(
    workspaceId: string,
    value: unknown,
    targets: readonly string[],
    shells: readonly string[] = []
  ): PostResult {
    if (!isBoardId(workspaceId)) return { ok: false, error: COMMENT_INVALID }
    const checked = checkComment(this.get(workspaceId), value, targets)
    if (!checked.ok) return checked
    const { text, ...options } = checked.draft
    const toShell = options.to !== undefined && shells.includes(options.to)
    const message = this.comment(workspaceId, text, { ...options, toShell })
    return message ? { ok: true, message } : { ok: false, error: COMMENT_INVALID }
  }

  /**
   * The board as `board messages` reads it for `terminalId` (D7, D8), marking the terminal as
   * having read it all; `since` is its mark before.
   */
  read(workspaceId: string, terminalId: string): { board: MessageBoard; since?: number } {
    if (!isBoardId(workspaceId) || !isBoardId(terminalId)) return { board: emptyMessageBoard() }
    const board = this.get(workspaceId)
    const marked = markRead(board, terminalId)
    if (marked.board.readMarks[terminalId] !== board.readMarks[terminalId]) {
      this.set(workspaceId, marked.board)
    }
    return { board, ...(marked.since !== undefined && { since: marked.since }) }
  }

  /**
   * An author's clock as the renderer saw it change (D11): done or not any more, or gone. A
   * malformed change or id changes nothing.
   */
  setClock(workspaceId: string, authorId: string, change: unknown): void {
    const checked = parseAuthorClockChange(change)
    if (!isBoardId(workspaceId) || !isBoardId(authorId) || !checked) return
    this.change(workspaceId, (board) => setAuthorClock(board, authorId, checked, this.now()))
  }

  /**
   * Removes what is due from the boards of `workspaceIds` and every board read so far (D12: at
   * launch and by main's cleanup timer).
   */
  expire(workspaceIds: Iterable<string> = []): void {
    const ids = new Set([...this.boards.keys(), ...[...workspaceIds].filter(isBoardId)])
    for (const id of ids) this.change(id, (board) => board)
  }

  /** The next time something on a board read so far is due to go; undefined for none. */
  nextExpiry(): number | undefined {
    const now = this.now()
    let next: number | undefined
    for (const board of this.boards.values()) {
      const due = nextExpiry(board, now, this.expiryMs())
      if (due !== undefined && (next === undefined || due < next)) next = due
    }
    return next
  }

  /** Delete on one message in the view (D13): it and its replies, each id kept as a tombstone. */
  deleteMessage(workspaceId: string, messageId: string): void {
    if (!isBoardId(workspaceId) || !isBoardId(messageId)) return
    this.change(workspaceId, (board) => deleteMessage(board, messageId, this.now()))
  }

  /** Delete all on an author's group (D13): `authorKey` an author's id, '' for the user. */
  deleteAuthor(workspaceId: string, authorKey: string): void {
    if (!isBoardId(workspaceId) || !isAuthorKey(authorKey)) return
    this.change(workspaceId, (board) => deleteAuthorMessages(board, authorKey, this.now()))
  }

  /** Clear board (D13): every message, each id kept as a tombstone. */
  clear(workspaceId: string): void {
    if (!isBoardId(workspaceId)) return
    this.change(workspaceId, (board) => clearMessages(board, this.now()))
  }

  /** The view shows the board on this machine (D16): `lastSeen` now. */
  seen(workspaceId: string): void {
    if (!isBoardId(workspaceId)) return
    this.change(workspaceId, (board) => markSeen(board, this.now()))
  }

  /**
   * The Sync folder's copy of the workspace's board merged into this machine's (D15), saved and
   * told as any change when it changes the messages, tombstones or clocks; the read marks and
   * `lastSeen` stay this machine's. What has run out is removed again, so a stale file brings
   * nothing expired back.
   */
  applySynced(workspaceId: string, synced: SyncedBoard): void {
    if (!isBoardId(workspaceId) || this.deletedIds.has(workspaceId)) return
    const board = this.get(workspaceId)
    const merged = mergeSynced(syncedPart(board), synced, this.now(), this.expiryMs())
    if (sameSynced(merged, board)) return
    this.set(workspaceId, { ...board, ...merged })
  }

  /** Deletes the workspace's board and its file (D13: deleting a workspace deletes its board). */
  deleteBoard(workspaceId: string): void {
    if (!isBoardId(workspaceId)) return
    this.deletedIds.add(workspaceId)
    this.boards.delete(workspaceId)
    this.unsaved.delete(workspaceId)
    this.remove(join(this.options.dir, boardFileName(workspaceId)))
    this.notify(workspaceId, emptyMessageBoard())
  }

  /** Whether the workspace's board was deleted this run, so it is never written again. */
  deleted(workspaceId: string): boolean {
    return this.deletedIds.has(workspaceId)
  }

  /**
   * At launch (D14): removes every file in the folder but the boards of `workspaceIds`, temporary
   * files a failed write left included. A missing folder is nothing to prune.
   */
  prune(workspaceIds: Iterable<string>): void {
    const keep = new Set([...workspaceIds].map(boardFileName))
    for (const name of this.names()) {
      if (keep.has(name)) continue
      this.remove(join(this.options.dir, name))
    }
    for (const id of [...this.boards.keys()]) {
      if (keep.has(boardFileName(id))) continue
      this.boards.delete(id)
      this.unsaved.delete(id)
    }
  }

  /** Writes every changed board now (at quit). */
  flush(): void {
    if (this.timer !== null) (this.options.clearTimer ?? clearTimeout)(this.timer as never)
    this.timer = null
    for (const id of [...this.unsaved]) {
      this.unsaved.delete(id)
      const board = this.boards.get(id)
      if (board) this.write(id, board)
    }
  }

  /** Applies `edit` to the workspace's board, saving and telling listeners when it changed it. */
  private change(workspaceId: string, edit: (board: MessageBoard) => MessageBoard): void {
    const board = this.get(workspaceId)
    const next = this.expired(edit(board))
    if (next !== board) this.set(workspaceId, next, false)
  }

  /** `board` without what is due to go now (D12: on every change). */
  private expired(board: MessageBoard): MessageBoard {
    return expireBoard(board, this.now(), this.expiryMs())
  }

  private expiryMs(): number {
    return this.options.expiryMs ?? MESSAGES_EXPIRY_MS
  }

  private set(workspaceId: string, changed: MessageBoard, expire = true): void {
    if (this.deletedIds.has(workspaceId)) return
    const board = expire ? this.expired(changed) : changed
    this.boards.set(workspaceId, board)
    this.unsaved.add(workspaceId)
    this.schedule()
    this.notify(workspaceId, board)
  }

  private notify(workspaceId: string, board: MessageBoard): void {
    for (const listener of [...this.listeners]) listener(workspaceId, board)
  }

  private schedule(): void {
    const setTimer = this.options.setTimer ?? ((run, ms) => setTimeout(run, ms))
    const clearTimer = this.options.clearTimer ?? ((t) => clearTimeout(t as never))
    if (this.timer !== null) clearTimer(this.timer)
    this.timer = setTimer(() => {
      this.timer = null
      this.flush()
    }, this.options.writeDelayMs ?? 200)
  }

  private load(workspaceId: string): MessageBoard | null {
    try {
      const path = join(this.options.dir, boardFileName(workspaceId))
      return parseMessageBoard(JSON.parse(this.options.fs.readFileSync(path, 'utf8')))
    } catch {
      return null
    }
  }

  private write(workspaceId: string, board: MessageBoard): void {
    const { fs, dir } = this.options
    const path = join(dir, boardFileName(workspaceId))
    const tmp = `${path}.tmp`
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.chmodSync(dir, 0o700)
      const fd = fs.openSync(tmp, 'w', 0o600)
      try {
        fs.writeFileSync(fd, JSON.stringify(board), 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      // A temporary file left by a crash may predate the mode above.
      fs.chmodSync(tmp, 0o600)
      fs.renameSync(tmp, path)
    } catch (err) {
      this.log(`message board not saved: ${String(err)}`)
    }
  }

  private names(): string[] {
    try {
      return this.options.fs.readdirSync(this.options.dir)
    } catch {
      return []
    }
  }

  private remove(path: string): void {
    try {
      this.options.fs.rmSync(path, { force: true })
    } catch (err) {
      this.log(`message board not removed: ${String(err)}`)
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private newId(): string {
    return (this.options.newId ?? randomUUID)()
  }

  private log(message: string): void {
    ;(this.options.log ?? console.error)(message)
  }
}
