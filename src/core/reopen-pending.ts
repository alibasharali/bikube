/**
 * Reopen at launch's pending terminals (#84 D3): every reopened terminal but the one in focus,
 * listed in the sidebar as not started until it is first shown. A start of one, by whatever path
 * opens it, takes it out (`starting`), and its split layout comes back once its main pane spawned
 * (D1.4); closing its row forgets it unstarted (`forget`). Runtime only; the record keeps each
 * as a running entry (D6), a starting one too until its main pane spawned or its start ended
 * (`recorded`), since a conversation check or a pending worktree may come first. Plain TS: the renderer injects the run state and the layout restore.
 */
import type { ReopenLayout, ReopenRunning } from './reopen-record'

export interface PendingTerminal {
  workspaceId: string
  /** As the launch record had it, `id` its id now (a temporary shell's new one). */
  entry: ReopenRunning
}

export interface ReopenPendingDeps {
  /** Whether the terminal's main pane runs now. */
  isRunning(id: string): boolean
  /** Settles once the terminal's main pane has spawned (true) or its start ended without (false). */
  whenSpawned(id: string): Promise<boolean>
  /** Brings the terminal's split layout back, its extra panes started one after another. */
  restoreLayout(workspaceId: string, id: string, layout: ReopenLayout): Promise<unknown>
}

export class ReopenPending {
  private readonly pending = new Map<string, PendingTerminal>()
  /** Taken out by a start whose main pane hasn't spawned yet: still in the record (D6). */
  private readonly starts = new Map<string, PendingTerminal>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly deps: ReopenPendingDeps) {}

  /** Lists the terminal as pending; one already running (an autostart shell) is taken as started. */
  add(workspaceId: string, entry: ReopenRunning): void {
    const terminal = { workspaceId, entry }
    if (this.deps.isRunning(entry.id)) {
      this.afterSpawn(terminal)
      return
    }
    this.pending.set(entry.id, terminal)
    this.notify()
  }

  has(id: string): boolean {
    return this.pending.has(id)
  }

  get(id: string): PendingTerminal | undefined {
    return this.pending.get(id)
  }

  /**
   * The launch record's entry for a terminal not running yet (D6): pending, or starting until its
   * main pane spawned or its start ended. Undefined for any other.
   */
  recorded(id: string): ReopenRunning | undefined {
    return (this.pending.get(id) ?? this.starts.get(id))?.entry
  }

  /** The pending terminals, in the order they were listed. */
  list(): PendingTerminal[] {
    return [...this.pending.values()]
  }

  /**
   * A start of the terminal begins (any open path): it is no longer pending, and its layout comes
   * back once its main pane spawned. Returns whether it was pending; idempotent.
   */
  starting(id: string): boolean {
    const terminal = this.pending.get(id)
    if (!terminal) return false
    this.pending.delete(id)
    this.starts.set(id, terminal)
    this.notify()
    this.afterSpawn(terminal)
    return true
  }

  /** Its row was closed (or it was deleted): forgotten without starting. Returns what it was. */
  forget(id: string): PendingTerminal | undefined {
    const starting = this.starts.delete(id)
    const terminal = this.pending.get(id)
    if (!terminal) {
      if (starting) this.notify()
      return undefined
    }
    this.pending.delete(id)
    this.notify()
    return terminal
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private afterSpawn(terminal: PendingTerminal): void {
    const { workspaceId, entry } = terminal
    const { layout } = entry
    const starting = this.starts.get(entry.id) === terminal
    if (!layout && !starting) return
    void this.deps
      .whenSpawned(entry.id)
      .then((spawned) => {
        // The layout is set before its panes start, so the record reads it live from here.
        const restored =
          spawned && layout ? this.deps.restoreLayout(workspaceId, entry.id, layout) : null
        // Running now (the record reads it live) or not started after all: out of the record.
        if (this.starts.get(entry.id) === terminal) {
          this.starts.delete(entry.id)
          this.notify()
        }
        return restored
      })
      .catch((err: unknown) => console.error('panes not reopened:', err))
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
