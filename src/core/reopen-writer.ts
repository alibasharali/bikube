/**
 * When the Reopen at launch record is written (#84 D6, D7, D8): 1 s after the last change to what
 * it holds, once more as the app starts quitting and never after, and deleted instead while the
 * setting is off and its one-time offer was answered. Node-free, timers injectable, so Vitest
 * drives it; the renderer's `reopen-writer.ts` wires it to the live state and main's file.
 */
import type { ReopenRecord } from './reopen-record'

/** The record is written this long after the last change to what it holds (D6). */
export const REOPEN_WRITE_DELAY_MS = 1000

/** Whether the record is kept up to date or deleted. */
export type ReopenWriteMode = 'write' | 'delete'

/**
 * D7, D8: written while Reopen at launch is on, and while it is off but its offer is still to
 * come (so there is something to offer); deleted once it is off and asked.
 */
export function reopenWriteMode(settings: {
  reopenAtLaunch: boolean
  reopenAsked: boolean
}): ReopenWriteMode {
  return settings.reopenAtLaunch || !settings.reopenAsked ? 'write' : 'delete'
}

export interface ReopenWriterOptions {
  /** The record of what is open now. */
  build(): ReopenRecord
  save(record: ReopenRecord): void
  remove(): void
  mode(): ReopenWriteMode
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

/** What a record holds apart from when it was saved, to tell a change from none. */
const contentKey = (record: ReopenRecord): string => JSON.stringify(record.workspaces)

/** Whether a record names something D8's prompt would offer: a running terminal or an editor tab. */
const hasContent = (record: ReopenRecord): boolean =>
  Object.values(record.workspaces).some(
    (w) => w.running.length > 0 || (w.tabs?.items.length ?? 0) > 0
  )

export interface ReopenWriterStart {
  /**
   * After the prompt's Not now (D8): the record on disk (the launch's, still to offer) is replaced
   * only once this run has something to offer, so a quit right after still asks at the next launch.
   */
  keepUntilContent?: boolean
  /**
   * Settles once the launch has put back what the launch record holds (D6: the views, tabs,
   * Agent setup rows and pending terminals, some of them only after main answered): nothing is
   * written or deleted before, not even at a quit, so the file keeps the launch record until then.
   */
  after?: Promise<unknown>
}

export class ReopenWriter {
  private started = false
  /** Started, but waiting for the launch to be restored (`ReopenWriterStart.after`). */
  private holding = false
  private quitting = false
  private timer: unknown = null
  /** What the last check saw, null before the first (or after a delete). */
  private lastKey: string | null = null
  /** Saves of a record with nothing to offer are skipped until one with something is saved. */
  private keeping = false

  constructor(private readonly options: ReopenWriterOptions) {}

  /** Begins keeping the record (after the launch has read it); in delete mode removes it. */
  start(options: ReopenWriterStart = {}): void {
    if (this.started || this.holding) return
    this.keeping = options.keepUntilContent === true
    const begin = (): void => {
      this.holding = false
      if (this.quitting) return
      this.started = true
      if (this.options.mode() === 'delete') this.options.remove()
      else this.check()
    }
    if (!options.after) return begin()
    this.holding = true
    void options.after.then(begin, begin)
  }

  /** Something the record holds may have changed: a write 1 s after the last change. */
  check(): void {
    if (!this.started || this.quitting || this.options.mode() !== 'write') return
    const key = contentKey(this.options.build())
    if (key === this.lastKey) return
    this.lastKey = key
    this.cancel()
    const setTimer = this.options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.timer = setTimer(() => {
      this.timer = null
      if (this.quitting || this.options.mode() !== 'write') return
      const record = this.options.build()
      this.lastKey = contentKey(record)
      this.save(record)
    }, REOPEN_WRITE_DELAY_MS)
  }

  /** The app starts quitting (D6): one last write now, then nothing, so the quit's stops stay out. */
  quit(): void {
    if (this.quitting) return
    this.cancel()
    if (this.started && this.options.mode() === 'write') this.save(this.options.build())
    this.quitting = true
  }

  /** The settings changed: turned off and asked deletes the record and stops writing (D7). */
  modeChanged(): void {
    if (!this.started || this.quitting) return
    if (this.options.mode() === 'delete') {
      this.cancel()
      this.lastKey = null
      this.options.remove()
    } else {
      this.check()
    }
  }

  private save(record: ReopenRecord): void {
    if (this.keeping && !hasContent(record)) return
    this.keeping = false
    this.options.save(record)
  }

  private cancel(): void {
    if (this.timer === null) return
    const clearTimer =
      this.options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
    clearTimer(this.timer)
    this.timer = null
  }
}
