/**
 * Main's side of the Sync folder's `bikube-messages.json` (#85 D15): plain TS with an injected fs,
 * so Vitest drives it with a fake folder and fake timers. Every read and write runs on the sync
 * folder's own queue (`enqueue`, #26 D2), with async fs, so a stalled folder never blocks main.
 *
 * One operation does both: it reads the file, merges each synced workspace's board into this
 * machine's (`boards.applySynced`, which saves and pushes a board that changed), then writes the
 * merge of the file and this machine's boards only when that adds something the file lacks, so a
 * merge that changes nothing writes nothing (no echo, #13 D4) and two machines whose clocks differ a
 * little never write each other's expiry back and forth. An unreadable file is never written over
 * (#13 D12); local posting goes on. Workspaces the synced board doesn't hold are neither applied
 * here nor written from here: the file's own copies of them are kept as they are (a workspace made
 * on another machine that this one hasn't saved yet stays in the file), but a board deleted here
 * this run is dropped from it, though the saved state may still hold its workspace for a moment.
 */
import { join } from 'node:path'
import { MESSAGES_EXPIRY_MS, type MessageBoard } from './message-board'
import {
  MESSAGES_SYNC_FILE_NAME,
  mergeSynced,
  parseMessagesFile,
  serializeMessagesFile,
  syncedPart,
  type SyncedBoard,
  type SyncedBoards
} from './message-sync-file'
import type { SyncFolderFs } from './sync-folder'

/** How long after a local change the file is written (D15). */
export const MESSAGES_SYNC_DELAY_MS = 200

export interface MessageSyncOptions {
  fs: SyncFolderFs
  /** The Sync folder in use, or null while sync is off. */
  folder: () => string | null
  /** Runs `operation` on the sync folder's queue (#26 D2); never rejects. */
  enqueue: <T>(operation: () => Promise<T>, fallback: T) => Promise<T>
  /** The synced board's workspaces (this machine's board after the last sync read). */
  workspaceIds: () => string[]
  /** This machine's boards: read, and merged with the file's (saving and telling on a change). */
  boards: {
    get(workspaceId: string): MessageBoard
    applySynced(workspaceId: string, synced: SyncedBoard): void
    /** Whether the workspace's board was deleted this run (D13): never synced again. */
    deleted?(workspaceId: string): boolean
  }
  now?: () => number
  /** D12's 72 h, shorter in the tests, as the store's. */
  expiryMs?: number
  log?: (message: string) => void
}

const EMPTY: SyncedBoard = { messages: [], tombstones: {}, authors: {} }

type ReadResult =
  | { kind: 'boards'; boards: SyncedBoards }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'unavailable'; reason: string }

export class MessageSync {
  /** The file's text as last read (normalized) or written; null before the first. */
  private last: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** A sync queued and not yet started, which a later one joins (as #26 D3). */
  private waiting: Promise<void> | null = null
  /** Set while the file's boards are applied here, whose changes need no write of their own. */
  private applying = false
  /** The last problem logged, so each is logged once. */
  private problem: string | null = null
  /** The file's workspaces this machine doesn't sync, as last read, kept in what it writes. */
  private others: SyncedBoards = {}

  constructor(private readonly options: MessageSyncOptions) {}

  /**
   * A board changed on this machine: synced within `MESSAGES_SYNC_DELAY_MS` when its synced part
   * differs from the file as last read or written. Ignored while sync is off.
   */
  noteChange(): void {
    if (this.applying || this.options.folder() === null) return
    if (this.last !== null && this.localText() === this.last) return
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.sync()
    }, MESSAGES_SYNC_DELAY_MS)
  }

  /**
   * Reads the file and merges it (the folder's watch or retry fired, a window gained focus, the
   * folder was set, or the launch read finished). Queued; joins a sync already waiting to start.
   */
  sync(): Promise<void> {
    if (this.waiting !== null) return this.waiting
    const run = this.options.enqueue(() => {
      this.waiting = null
      return this.syncNow()
    }, undefined)
    this.waiting = run
    return run
  }

  /** Syncs a pending change now, behind anything queued (at quit). */
  flush(): Promise<void> {
    if (this.timer === null) return Promise.resolve()
    clearTimeout(this.timer)
    this.timer = null
    return this.sync()
  }

  /** Whether a change waits for its sync or one is queued (quit's hold). */
  busy(): boolean {
    return this.timer !== null || this.waiting !== null
  }

  private async syncNow(): Promise<void> {
    const folder = this.options.folder()
    if (folder === null) return
    const read = await this.readFile(folder)
    if (read.kind !== 'boards') {
      this.report(`${MESSAGES_SYNC_FILE_NAME} ${read.kind} (${read.reason}); not writing`)
      return
    }
    this.problem = null
    // The folder may have changed or sync gone off while the read ran.
    if (this.options.folder() !== folder) return
    const ids = this.ids()
    this.applying = true
    try {
      for (const id of ids) {
        const synced = read.boards[id]
        if (synced) this.options.boards.applySynced(id, synced)
      }
    } finally {
      this.applying = false
    }
    const now = this.now()
    const expiryMs = this.options.expiryMs ?? MESSAGES_EXPIRY_MS
    const next: SyncedBoards = {}
    const file: SyncedBoards = {}
    for (const id of ids) {
      const theirs = read.boards[id] ?? EMPTY
      next[id] = mergeSynced(theirs, syncedPart(this.options.boards.get(id)), now, expiryMs)
      file[id] = mergeSynced(theirs, EMPTY, now, expiryMs)
    }
    const others: SyncedBoards = {}
    for (const [id, theirs] of Object.entries(read.boards)) {
      if (ids.includes(id)) continue
      file[id] = mergeSynced(theirs, EMPTY, now, expiryMs)
      if (!this.deleted(id)) others[id] = file[id]
    }
    this.others = others
    const text = serializeMessagesFile({ ...others, ...next })
    this.last = text
    if (text !== serializeMessagesFile(file)) await this.write(folder, text)
  }

  private localText(): string {
    const boards: SyncedBoards = {}
    for (const id of this.ids()) boards[id] = syncedPart(this.options.boards.get(id))
    return serializeMessagesFile({ ...this.others, ...boards })
  }

  /** The synced board's workspaces but those deleted here this run. */
  private ids(): string[] {
    return this.options.workspaceIds().filter((id) => !this.deleted(id))
  }

  private deleted(id: string): boolean {
    return this.options.boards.deleted?.(id) ?? false
  }

  private async readFile(folder: string): Promise<ReadResult> {
    let text: string
    try {
      text = await this.options.fs.readFile(join(folder, MESSAGES_SYNC_FILE_NAME), 'utf8')
    } catch (err) {
      if (!isMissing(err)) return { kind: 'unavailable', reason: String(err) }
      try {
        if ((await this.options.fs.stat(folder)).isDirectory())
          return { kind: 'boards', boards: {} }
        return { kind: 'unavailable', reason: `${folder} is not a directory` }
      } catch (statErr) {
        return { kind: 'unavailable', reason: String(statErr) }
      }
    }
    const parsed = parseMessagesFile(text)
    if (!parsed.ok) return { kind: 'unreadable', reason: parsed.reason }
    return { kind: 'boards', boards: parsed.boards }
  }

  /** Writes `text` atomically (temp file, flushed, renamed over the file, as the board's file). */
  private async write(folder: string, text: string): Promise<void> {
    const path = join(folder, MESSAGES_SYNC_FILE_NAME)
    const tmpPath = `${path}.tmp`
    const fs = this.options.fs
    try {
      const file = await fs.open(tmpPath, 'w')
      try {
        await file.writeFile(text, 'utf8')
        await file.sync()
      } finally {
        await file.close()
      }
      await fs.rename(tmpPath, path)
    } catch (err) {
      this.last = null
      this.report(`${MESSAGES_SYNC_FILE_NAME} not written: ${String(err)}`)
    }
  }

  private report(problem: string): void {
    if (problem === this.problem) return
    this.problem = problem
    ;(this.options.log ?? console.error)(problem)
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }
}

const isMissing = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT'
